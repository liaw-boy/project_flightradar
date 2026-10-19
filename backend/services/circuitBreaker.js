'use strict';
// Per-source circuit breaker for the flight data fusion engine. Backed by
// state/appState's sourceHealth object, so the module-level circuit state
// (open/tripped/reset) is visible to every consumer that imports it.
const logger = require('../logger');
const { sourceHealth } = require('../state/appState');
const { notifyDiscord } = require('./discordNotifier');

const SOURCE_CB_MS = 5 * 60_000;      // legacy fixed-ms default, kept for explicit-ms callers
const SOURCE_CB_MAX_MS = 30 * 60_000; // legacy cap

// [2026-09-06] adsb.lol/adsb.fi went "both failed" 58k times in 7 days
// despite adsb.lol's own public status page showing 100% uptime that same
// week (github.com/adsblol/status) — the upstream was fine; a single 5s
// network blip was getting trip'd at a flat 5-minute cooldown (doubling to
// 30m on the next unlucky cycle) regardless of what actually failed. Real
// abuse blocks (403) and real quota signals (429) warrant a long cooldown;
// a timeout or a 5xx from an otherwise-healthy host doesn't. Classifying the
// failure lets each kind back off on its own, appropriately-sized curve
// instead of one flat curve for everything — see cockatiel/opossum (Node's
// two most common circuit-breaker libs), whose default reset timeouts sit
// in the 10-30s range specifically for this reason.
const FAILURE_TIERS = {
    // Confirmed access block — retrying soon just extends the ban. adsb.fi's
    // own published policy: "Requests returning a 400, 401, 403, 404, or 429
    // status code count toward the [restriction] limit" — a fixed 1h cooldown
    // that never escalated meant every hourly retry landed another 403,
    // which by that policy re-armed the restriction forever. Observed: 70
    // consecutive hourly 403s (2.9 days straight) on adsb.fi-snap, since the
    // very first request this service instance made — never once recovered
    // because we kept refreshing our own block. Escalate like rateLimited so
    // a real temporary IP restriction gets long enough gaps to actually
    // expire, instead of us re-triggering it every single hour indefinitely.
    blocked:     { baseMs: 60 * 60_000, maxMs: 24 * 60 * 60_000 },
    // A real quota/abuse signal from the host — back off meaningfully, but
    // don't lock it out for as long as a confirmed block.
    rateLimited: { baseMs: 5 * 60_000, maxMs: 30 * 60_000 },
    // Timeout, connection reset, 5xx, or anything else with no explicit
    // status — most likely a momentary blip on an otherwise-healthy host.
    // Short base so the very next poll cycle (5s later) is already past a
    // first-offense cooldown, escalating only if it keeps happening.
    transient:   { baseMs: 10_000, maxMs: 5 * 60_000 },
};

// [2026-10-06] Breaker state used to live only in memory, so every restart
// (deploy, host reboot) forgot that a source was blocked and re-probed all
// of them within the same second — observed 2026-10-06 02:53:13: al-mil,
// al-ladd and adsb.fi-snap all 403'd again right after a reboot, each one
// back at "fail #1". Per adsb.fi's policy every 403/429 counts toward the
// restriction, so restarts kept re-arming the ban. Persist the long-lived
// tiers (blocked / rateLimited) and restore them on load, so cooldowns and
// their escalation survive a restart. Transient blips aren't worth keeping.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PERSIST_TIERS = new Set(['blocked', 'rateLimited']);
const PERSIST_MAX_AGE_MS = 48 * 60 * 60_000; // drop entries whose cooldown ended >48h ago
const SAFE_KEY = /^[A-Za-z0-9._-]{1,40}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RESTORED_COOLDOWN_MS = 24 * 60 * 60_000; // longest tier cooldown (blocked.maxMs)
const MAX_RESTORED_FAILS = 50;
const STATE_FILE = process.env.CB_STATE_FILE || path.join(__dirname, '..', 'data', 'circuit-breaker-state.json');
const PERSIST_ENABLED = !process.env.JEST_WORKER_ID;

function loadPersistedState() {
    if (!PERSIST_ENABLED) return;
    let saved;
    try {
        saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    } catch (e) {
        if (e.code !== 'ENOENT') logger.warn('CB', `ignoring unreadable breaker state file: ${e.message}`);
        return;
    }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
    const now = Date.now();
    const restored = [];
    for (const [k, v] of Object.entries(saved)) {
        // The file is plain JSON on disk: treat it as untrusted. Whitelist keys (and refuse
        // prototype-polluting ones — JSON.parse makes "__proto__" an own key), require finite
        // numbers, and clamp so a bad value can't block a source forever.
        if (!SAFE_KEY.test(k) || FORBIDDEN_KEYS.has(k)) continue;
        if (!v || typeof v !== 'object' || !PERSIST_TIERS.has(v.tier) || !Number.isFinite(v.cbUntil)) continue;
        if (v.cbUntil < now - PERSIST_MAX_AGE_MS) continue;
        const cbUntil = Math.min(v.cbUntil, now + MAX_RESTORED_COOLDOWN_MS);
        sourceHealth[k] = {
            cbUntil,
            consecutiveFails: Math.min(MAX_RESTORED_FAILS, Math.max(1, Math.floor(Number(v.consecutiveFails)) || 1)),
            tier: v.tier,
            lastFailReason: typeof v.lastFailReason === 'string' ? v.lastFailReason : null,
        };
        restored.push(`${k}(${v.tier}, ${Math.max(0, Math.ceil((cbUntil - now) / 60_000))} min left, fail #${sourceHealth[k].consecutiveFails})`);
    }
    if (restored.length) logger.info('CB', `restored breaker state: ${restored.join(', ')}`);
}

let _persistTimer = null;
function schedulePersist() {
    if (!PERSIST_ENABLED || _persistTimer) return;
    _persistTimer = setTimeout(() => {
        _persistTimer = null;
        const out = {};
        for (const [k, v] of Object.entries(sourceHealth)) {
            if (v && PERSIST_TIERS.has(v.tier)) {
                out[k] = { cbUntil: v.cbUntil, consecutiveFails: v.consecutiveFails, tier: v.tier, lastFailReason: v.lastFailReason ?? null };
            }
        }
        // Unique temp name + 'wx' (O_EXCL): never follows a pre-planted symlink or clobbers a
        // file another process left in the (group-writable) data dir.
        const tmp = `${STATE_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        fs.promises.writeFile(tmp, JSON.stringify(out), { flag: 'wx', mode: 0o600 })
            .then(() => fs.promises.rename(tmp, STATE_FILE))
            .catch(e => {
                logger.warn('CB', `failed to persist breaker state: ${e.message}`);
                fs.promises.unlink(tmp).catch(() => {});
            });
    }, 1000);
    _persistTimer.unref?.();
}

loadPersistedState();

const cbOpen = k => (sourceHealth[k]?.cbUntil || 0) > Date.now();

function classifyFailure(reason = '') {
    if (/\b403\b/.test(reason)) return 'blocked';
    if (/\b429\b/.test(reason)) return 'rateLimited';
    return 'transient';
}

// reasonOrMs: a caught error's message string (preferred — gets classified
// into a tier above) or, for backward compatibility, an explicit ms number.
// Escalation (2x per consecutive fail, capped per-tier) only compounds
// within the SAME tier — a source flapping between transient blips and a
// real 429 shouldn't inherit backoff built up under the other failure kind.
const cbTrip = (k, reasonOrMs) => {
    const prev = sourceHealth[k];
    const explicitMs = typeof reasonOrMs === 'number';
    const tierKey = explicitMs ? null : classifyFailure(reasonOrMs);
    const tier = tierKey ? FAILURE_TIERS[tierKey] : null;
    const consecutiveFails = (!explicitMs && prev?.tier === tierKey) ? (prev.consecutiveFails || 0) + 1 : 1;
    const backoffMs = explicitMs
        ? reasonOrMs
        : Math.min(tier.baseMs * (2 ** (consecutiveFails - 1)), tier.maxMs);
    // Capture before overwriting sourceHealth[k] below — used for the
    // enter/already-in-blocked distinction right after.
    const enteringBlocked = tierKey === 'blocked' && prev?.tier !== 'blocked';
    sourceHealth[k] = {
        ...prev,
        cbUntil: Date.now() + backoffMs,
        consecutiveFails,
        tier: tierKey,
        lastFailReason: typeof reasonOrMs === 'string' ? reasonOrMs : (prev?.lastFailReason ?? null),
    };
    logger.warn('CB', `${k} tripped — ${tierKey ? `tier=${tierKey} (${reasonOrMs})` : 'explicit-ms'}, cooldown=${Math.round(backoffMs / 1000)}s, fail #${consecutiveFails}`);
    if (PERSIST_TIERS.has(tierKey) || PERSIST_TIERS.has(prev?.tier)) schedulePersist();

    // [2026-09-29] A source sitting in the "blocked" tier (confirmed
    // 403/429 access-denial, up to a 24h cooldown) used to produce zero
    // external signal — this is exactly how adsb.fi-snap, re-api.adsb.lol
    // and all three airplanes.live endpoints sat silently 403'd for an
    // unknown stretch, only noticed once /internal/metrics happened to
    // surface sourceHealth. Alert once on the transition into "blocked"
    // (not on every re-trip while already there, which would just repeat
    // hourly) so a real access-denial is visible without having to go
    // looking for it.
    if (enteringBlocked) {
        notifyDiscord({
            icon: 'outageDown', color: 'orange',
            title: `AEROSTRAT 資料來源遭封鎖: ${k}`,
            description: `**${k}** 收到確認性封鎖回應（${reasonOrMs}），已進入長冷卻（最長 24 小時，逐次翻倍）。這類封鎖通常是存取被拒絕或超出用量限制，不會短時間內自己恢復——可能需要重新申請授權、調整請求方式，或該來源本身有其他規則變動。`,
        }, 'DISCORD_OUTAGE_WEBHOOK_URL');
    }
};

const cbReset = (k, count, latency) => {
    const prev = sourceHealth[k];
    const recoveringFromBlock = prev?.tier === 'blocked' && (prev.cbUntil || 0) > 0;
    sourceHealth[k] = { cbUntil: 0, consecutiveFails: 0, lastOk: Date.now(), lastCount: count, lastLatency: latency };
    if (PERSIST_TIERS.has(prev?.tier)) schedulePersist();
    if (recoveringFromBlock) {
        notifyDiscord({
            icon: 'outageUp', color: 'green',
            title: `AEROSTRAT 資料來源已恢復: ${k}`,
            description: `**${k}** 從封鎖狀態恢復，目前請求正常回應。`,
        }, 'DISCORD_OUTAGE_WEBHOOK_URL');
    }
};

// A source held open by its circuit breaker used to fail silently — the skip
// path logged nothing, so a permanently dead upstream (adsb.fi's /snapshot
// started returning 403) looked identical to a healthy one in the logs.
// Report it, throttled per source so a long outage doesn't flood the log.
const CB_LOG_THROTTLE_MS = 10 * 60_000;
const _cbLoggedAt = {};
function logSuppressedSource(key) {
    const now = Date.now();
    if (now - (_cbLoggedAt[key] || 0) < CB_LOG_THROTTLE_MS) return;
    _cbLoggedAt[key] = now;
    const until = sourceHealth[key]?.cbUntil || now;
    const fails = sourceHealth[key]?.consecutiveFails || 0;
    logger.warn('SYNC', `${key} suppressed by circuit breaker — ${Math.ceil((until - now) / 60_000)} min left, ${fails} consecutive failures`);
}

module.exports = { SOURCE_CB_MS, FAILURE_TIERS, classifyFailure, cbOpen, cbTrip, cbReset, logSuppressedSource };
