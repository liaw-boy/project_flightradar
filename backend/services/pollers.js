'use strict';
// [v11.0] Polling engine — the regional baseline (Taiwan + Japan), plus
// enrichAndIngest (typecode/operator/model enrichment + TrackPoint write).
//
// ingestTrackPoints is factory-injected rather than required directly: it's
// produced by server.js's createTrackIngest() call, which closes over
// Route/TrackPoint/FlightSession/broadcastTrackPoint — re-requiring that
// factory here would construct a second, unsynced set of instances.
// triggerBackgroundResolution is likewise a plain function living in
// server.js's module scope (its own pendingResolutions Set), not something
// requirable on its own. normalizeAcRecord has no such state and could be
// required directly from planeSources.js, but stays injected for symmetry.
const logger = require('../logger');
const { cbOpen, cbTrip, cbReset, logSuppressedSource } = require('./circuitBreaker');
const { mergeStates } = require('./stateMerge');
const { pruneAndBroadcast } = require('./broadcastEngine');
const { isValidTypecode } = require('../utils/planeGuards');
const {
    masterStateMap, aircraftMetadataIndex, ingestionStats, activeSessions,
    getGlobalPlanesCache,
} = require('../state/appState');
const { getClientCount } = require('../socketEngine');
const Aircraft = require('../db/aircraftStore');
const MictronicsDb = require('../db/mictronicsDb');
const { notifyDiscord } = require('./discordNotifier');
const { createStuckGuard } = require('../utils/stuckGuard');
const { upstreamUserAgent } = require('../utils/userAgent');
const { QUERY_CIRCLES, QUERY_RADIUS_NM, inCoverage } = require('./coverageArea');

function createPollers({ normalizeAcRecord, ingestTrackPoints, triggerBackgroundResolution, regionRequestGapMs = 1100, afterRegion = async () => {} }) {

    // ── Tier 1: Regional Baseline (Taiwan + Japan) ─────────────────────────────
    // Primary: adsb.fi v3, one query per coverage circle (15s interval — see
    // server.js's setInterval(fetchGlobalBaseline, ...)).
    // Fallback: adsb.lol, per missed region, inside its 500/day limit.

    // A single failed cycle (one source hiccup) is normal and already handled by
    // the per-source circuit breakers. This tracks the harder failure: adsb.lol
    // AND adsb.fi-snap both empty in the same cycle — the whole tier is dark,
    // not just one upstream. Escalates to an ERROR-level, throttled alert once
    // that's been true for several consecutive cycles, so it's visible without
    // a human having to notice the map went stale.
    let _consecutiveTotalOutageCycles = 0;
    // [2026-09-01] Was 3 (~15s). Raised to 8 back when there was a third
    // fallback tier (OpenSky, since removed — see git history) whose own
    // independent 30s throttle window meant every gap between its attempts
    // legitimately reported "all sources failed" and falsely tripped a 15s
    // threshold. That specific false-positive source is gone now that this is
    // strictly a two-source (adsb.lol/adsb.fi-snap) check, but the 8-cycle
    // debounce is still a reasonable guard against a handful of transient
    // blips landing back-to-back, so it's left as-is rather than re-tuned
    // without real outage data to tune it against.
    //
    // Must match setInterval(fetchGlobalBaseline, ...) in server.js — used
    // below to report actual outage duration. This drifted silently before
    // (hardcoded as "* 5" for the original 5s interval, still "* 5" after
    // the interval moved to 10s, so every outage alert under-reported its
    // real duration by 2x); named here so a future interval change can't
    // silently do the same thing a third time.
    const GLOBAL_BASELINE_INTERVAL_SEC = 15;
    const TOTAL_OUTAGE_ALERT_THRESHOLD = 8;       // ~120s of zero data at the 15s poll interval
    const TOTAL_OUTAGE_ALERT_THROTTLE_MS = 5 * 60_000; // re-announce at most once per 5 min while it persists
    let _lastTotalOutageAlertAt = 0;
    // [2026-09-09] Down-detection was debounced (8 consecutive failed cycles)
    // but recovery was not — a single successful cycle right after the alert
    // fired immediately reset the outage counter and sent "已恢復", even when
    // the upstream was still flapping and died again on the very next cycle.
    // That produced the 恢復→全滅→恢復 spam seen in Discord within minutes.
    // Mirror the same debounce on the way back up: only announce recovery
    // once the source has stayed healthy for several consecutive cycles.
    let _outageAlertActive = false;   // true once the down-alert has actually fired
    let _recoverySuccessStreak = 0;
    const RECOVERY_CONFIRM_CYCLES = 3; // ~15s of sustained data before declaring recovered

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    // Both providers use the same path shape and cap the radius at 250 NM.
    // (The fallback used to ask for 1000 NM: adsb.lol answers that with 403,
    // which the breaker read as a ban, so it never once worked.)
    async function fetchCircle(baseUrl, c) {
        const r = await fetch(`${baseUrl}/lat/${c.lat}/lon/${c.lon}/dist/${QUERY_RADIUS_NM}`, {
            headers: { 'User-Agent': upstreamUserAgent() },
            signal: AbortSignal.timeout(5000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = await r.json().catch(() => null);
        if (!Array.isArray(data?.ac)) throw new Error('unusable response body');
        // Positions are merged by time, so a source with a wrong clock would block the other one.
        const sourceNow = Math.abs(data.now - Date.now()) < 60_000 ? data.now : Date.now();
        const planes = [];
        for (const ac of data.ac) {
            try {
                const p = normalizeAcRecord(ac, sourceNow);
                if ((p.icao24 || p.hex) && inCoverage(p.lat, p.lng)) planes.push(p);
            } catch { /* one malformed record must not cost the region */ }
        }
        return planes;
    }
    const byId = planes => [...new Map(planes.map(p => [p.icao24 || p.hex, p])).values()]; // circles overlap

    // circle name -> ms of its last good answer, from either provider. Starts at
    // "now" so a restart does not read as every region having been dark.
    const _circleOkAt = new Map(QUERY_CIRCLES.map(c => [c.name, Date.now()]));
    let _nextCircle = 0;

    // One region failing is not the host failing: the round carries on, and only
    // stops at a second failure or at any 4xx (adsb.fi counts those towards an IP
    // ban). The next round starts after the last region asked, so the regions
    // behind a failing one still get their turn.
    async function fetchAdsbFiRegion() {
        if (cbOpen('adsb.fi-v3')) { logSuppressedSource('adsb.fi-v3'); return { states: [], missed: QUERY_CIRCLES }; }
        const t0 = performance.now();
        const order = [...QUERY_CIRCLES.slice(_nextCircle), ...QUERY_CIRCLES.slice(0, _nextCircle)];
        const answered = new Set();
        const planes = [];
        let failures = 0, lastError = 'no aircraft in any region';
        for (const [i, c] of order.entries()) {
            if (i > 0 && regionRequestGapMs > 0) await sleep(regionRequestGapMs); // adsb.fi: 1 req/s
            _nextCircle = (QUERY_CIRCLES.indexOf(c) + 1) % QUERY_CIRCLES.length;
            try {
                planes.push(...await fetchCircle('https://opendata.adsb.fi/api/v3', c));
                answered.add(c);
            } catch (e) {
                lastError = e.message;
                logger.warn('SYNC', `adsb.fi-v3 ${c.name} failed: ${e.message}`);
                if (/^HTTP 4/.test(e.message)) { cbTrip('adsb.fi-v3', e.message); break; }
                if (++failures === 2) break;
            }
        }
        // Six empty answers are an upstream fault, not an empty sky.
        if (planes.length === 0) {
            if (!cbOpen('adsb.fi-v3')) cbTrip('adsb.fi-v3', lastError);
            return { states: [], missed: QUERY_CIRCLES };
        }
        for (const c of answered) _circleOkAt.set(c.name, Date.now());
        if (!cbOpen('adsb.fi-v3')) cbReset('adsb.fi-v3', planes.length, Math.round(performance.now() - t0));
        return { states: byId(planes), missed: QUERY_CIRCLES.filter(c => !answered.has(c)) };
    }

    // adsb.lol allows 500 req/day per IP, shared with server.js's trace/static
    // proxies, so this takes at most 300 in any 24 h. Aircraft stay on the map for
    // 90 s: a region is asked for once it has missed two rounds, then once a minute.
    // A total outage spends 6 a minute, so the last 100 are kept for Taiwan.
    // shortcut: the count is in memory and restarts at 0 with the service; persist
    // it if adsb.lol ever answers 429 after a restart.
    const ADSB_LOL_LIMIT = 300;
    const ADSB_LOL_TAIWAN_RESERVE = 100;
    const ADSB_LOL_WINDOW_MS = 24 * 60 * 60_000;
    const ADSB_LOL_DARK_AFTER_MS = 25_000; // under two rounds, so timer jitter does not cost a third
    const ADSB_LOL_CIRCLE_INTERVAL_MS = 55_000; // under four rounds, same reason
    let _adsbLolSpentAt = []; // ms of each request in the window
    let _adsbLolOkAt = 0;
    const _adsbLolLimitNotedAt = new Map(); // limit -> ms, told at most once a day
    const _adsbLolServedAt = new Map();
    const _adsbLolAskedAt = new Map();
    async function fetchAdsbLolFallback(missed) {
        const planes = [];
        const t0 = performance.now();
        let asked = 0;
        // Longest-waiting first, so one region that keeps failing cannot hold up the rest.
        const waiting = [...missed].sort((a, b) => (_adsbLolAskedAt.get(a.name) || 0) - (_adsbLolAskedAt.get(b.name) || 0));
        for (const c of waiting) {
            const now = Date.now();
            if (now - _circleOkAt.get(c.name) < ADSB_LOL_DARK_AFTER_MS) continue;
            if (now - (_adsbLolServedAt.get(c.name) || 0) < ADSB_LOL_CIRCLE_INTERVAL_MS) continue;
            if (cbOpen('adsb.lol')) { logSuppressedSource('adsb.lol'); break; }
            _adsbLolSpentAt = _adsbLolSpentAt.filter(t => now - t < ADSB_LOL_WINDOW_MS);
            const limit = c.name === 'taiwan' ? ADSB_LOL_LIMIT : ADSB_LOL_LIMIT - ADSB_LOL_TAIWAN_RESERVE;
            if (_adsbLolSpentAt.length >= limit) {
                if (!(now - _adsbLolLimitNotedAt.get(limit) < ADSB_LOL_WINDOW_MS)) {
                    _adsbLolLimitNotedAt.set(limit, now);
                    logger.warn('SYNC', `adsb.lol allowance used up for ${c.name} (${limit} in 24 h)`);
                    notifyDiscord({
                        icon: 'outageDown', color: 'orange',
                        title: 'AEROSTRAT 備援額度用完',
                        description: `adsb.fi 持續失敗，備援 adsb.lol 的每日額度已用到上限，${c.name === 'taiwan' ? '台灣' : '日本各區'}暫時停止更新。`,
                    }, 'DISCORD_OUTAGE_WEBHOOK_URL');
                }
                continue;
            }
            _adsbLolSpentAt.push(now);
            _adsbLolAskedAt.set(c.name, now);
            if (asked++ > 0 && regionRequestGapMs > 0) await sleep(regionRequestGapMs);
            try {
                planes.push(...await fetchCircle('https://api.adsb.lol/v2', c));
                _adsbLolServedAt.set(c.name, now);
                _circleOkAt.set(c.name, Date.now());
                cbReset('adsb.lol', planes.length, Math.round(performance.now() - t0));
            } catch (e) {
                cbTrip('adsb.lol', e.message);
                logger.warn('SYNC', `adsb.lol ${c.name} failed: ${e.message}`);
                break;
            }
        }
        if (planes.length > 0) _adsbLolOkAt = Date.now();
        return byId(planes);
    }

    const _baselineGuard = createStuckGuard('fetchGlobalBaseline', notifyDiscord);
    function publish(states) {
        mergeStates(states, 'upsert');
        pruneAndBroadcast();
    }
    async function fetchGlobalBaseline() {
        if (_baselineGuard.shouldSkip()) return;
        _baselineGuard.enter();
        const t0 = performance.now();

        try {
            // [2026-10-19] Regional, not global. adsb.lol's public API allows
            // 500 requests/day per IP (x-ratelimit-limit: 500;w=86400); the old
            // 15s whole-world poll made ~5,760/day and sat in 429 most of the
            // day. adsb.fi's public v3 endpoint allows 1 req/s with no daily cap,
            // so it is now primary: one 250 NM query per coverage circle (see
            // coverageArea.js). adsb.fi's /v2/snapshot is feeder-only (always
            // 403, and 403s count toward an IP restriction) and is no longer
            // called. adsb.lol only fills regions adsb.fi missed.
            const primary = await fetchAdsbFiRegion();
            if (primary.states.length > 0) publish(primary.states); // do not make these wait for the fallback
            const filled = primary.missed.length > 0 ? await fetchAdsbLolFallback(primary.missed) : [];
            if (filled.length > 0) publish(filled); // merge keeps the newer position when both have a plane
            const states = byId([...filled, ...primary.states]);
            const source = [primary.states.length > 0 && 'adsb.fi-v3', filled.length > 0 && 'adsb.lol'].filter(Boolean).join('+');

            // Between two fallback rounds (one a minute) there is nothing new, but
            // the map is still inside the aircraft lifetime: not an outage.
            if (states.length === 0 && Date.now() - _adsbLolOkAt < 90_000) return;
            if (states.length === 0) {
                logger.warn('SYNC', 'Global baseline: all sources failed — using stale cache');
                getGlobalPlanesCache().stale = true;

                _consecutiveTotalOutageCycles++;
                _recoverySuccessStreak = 0; // any failure cancels a recovery in progress
                if (_consecutiveTotalOutageCycles >= TOTAL_OUTAGE_ALERT_THRESHOLD) {
                    const now = Date.now();
                    if (now - _lastTotalOutageAlertAt >= TOTAL_OUTAGE_ALERT_THROTTLE_MS) {
                        _lastTotalOutageAlertAt = now;
                        _outageAlertActive = true;
                        const outageSec = _consecutiveTotalOutageCycles * GLOBAL_BASELINE_INTERVAL_SEC;
                        logger.error('ALERT', `Global baseline dark for ${outageSec}s+ — adsb.fi-v3 AND adsb.lol both failed this cycle. Map is serving stale data.`);
                        notifyDiscord({
                            icon: 'outageDown', color: 'orange',
                            title: 'AEROSTRAT 資料來源全滅',
                            description: `adsb.fi-v3、adsb.lol 兩個來源同一輪都失敗，已持續 **${outageSec} 秒**以上，地圖目前在用舊快取撐著（stale）。\n（每 5 分鐘最多重複提醒一次，直到恢復為止）`,
                        }, 'DISCORD_OUTAGE_WEBHOOK_URL');
                    }
                }
                return;
            }
            if (_outageAlertActive) {
                // Require several consecutive healthy cycles before declaring
                // recovery — a lone successful poll right after an outage is
                // often just the upstream flickering, not a real recovery.
                _recoverySuccessStreak++;
                if (_recoverySuccessStreak < RECOVERY_CONFIRM_CYCLES) {
                    // Still probationary: keep serving data (states aren't discarded
                    // below) but don't reset the outage bookkeeping yet.
                } else {
                    const outageSec = _consecutiveTotalOutageCycles * GLOBAL_BASELINE_INTERVAL_SEC;
                    notifyDiscord({
                        icon: 'outageUp', color: 'green',
                        title: 'AEROSTRAT 資料來源已恢復',
                        description: `先前中斷約 **${outageSec} 秒**，目前來源: ${source}`,
                    }, 'DISCORD_OUTAGE_WEBHOOK_URL');
                    _outageAlertActive = false;
                    _recoverySuccessStreak = 0;
                    _consecutiveTotalOutageCycles = 0;
                }
            } else {
                _consecutiveTotalOutageCycles = 0;
            }

            logger.info('SYNC', `✅ Regional baseline: ${states.length} planes | source: ${source} | ${Math.round(performance.now()-t0)}ms`);

            await enrichAndIngest();
            await afterRegion(performance.now() - t0); // shares adsb.fi's 1 req/s, so it runs inside the round

        } catch (e) {
            logger.error('SYNC', `Global baseline error: ${e.message}`);
            getGlobalPlanesCache().stale = true;
        } finally {
            _baselineGuard.exit();
        }
    }

    // ── Enrichment + TrackPoint ingestion (called after global baseline) ───────
    // [perf] Per-icao24 cooldown: skip Aircraft upsert if written < 5 min ago and no clients
    const _aircraftWriteCooldown = new Map(); // icao24 → last write timestamp (ms)
    // [MEM-LEAK] Never had its own cleanup — an icao24 that leaves masterStateMap
    // (and is properly reaped everywhere else) stayed in here forever. Swept
    // below on the same 5-minute cadence as the write-cooldown window itself.
    let _lastCooldownSweepAt = 0;
    const COOLDOWN_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
    // [2026-09-06 incident] Track-point ingestion silently stopped for ~27h
    // with zero errors logged — was a plain boolean guard with no watchdog,
    // so a stuck lock (never reaching its own finally) skipped every later
    // call forever with zero trace. createStuckGuard replaces the ad-hoc
    // skip-counter this used to have with the same alert+force-clear
    // mechanism the other three pollers now use — see utils/stuckGuard.js
    // and the 2026-09-27 incident (fetchGlobalBaseline stuck 45 minutes).
    const _enrichGuard = createStuckGuard('enrichAndIngest', notifyDiscord);
    async function enrichAndIngest() {
        if (_enrichGuard.shouldSkip()) return;
        _enrichGuard.enter();
        const finalStates = Array.from(masterStateMap.values());

        try {
            // Phase 1: Write-back enriched fields to Aircraft DB
            // [perf] Only upsert if: (a) has clients watching, OR (b) this icao24 hasn't been written in 5 min
            const hasClients = getClientCount() > 0;
            const now = Date.now();
            const WRITE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

            if (now - _lastCooldownSweepAt > COOLDOWN_SWEEP_INTERVAL_MS) {
                _lastCooldownSweepAt = now;
                const liveIds = new Set(finalStates.map(p => p.icao24));
                for (const icao24 of _aircraftWriteCooldown.keys()) {
                    if (!liveIds.has(icao24)) _aircraftWriteCooldown.delete(icao24);
                }
            }

            const writebackOps = finalStates
                .filter(p => {
                    if (!(p.registration || p.operator || p.typecode || p.description)) return false;
                    const lastWrite = _aircraftWriteCooldown.get(p.icao24) || 0;
                    if (!hasClients && now - lastWrite < WRITE_COOLDOWN_MS) return false;
                    _aircraftWriteCooldown.set(p.icao24, now);
                    return true;
                })
                .map(p => {
                    // Defense in depth against the same class of bug this cache
                    // already got polluted by once — never persist a signal-source
                    // label as if it were a typecode, regardless of how p.typecode
                    // ended up set this cycle.
                    const typecode = isValidTypecode(p.typecode) ? p.typecode : null;
                    return {
                        updateOne: {
                            filter: { $or: [{ icao24: p.icao24 }, { hex: p.icao24 }] },
                            update: {
                                $set: Object.fromEntries([
                                    ['icao24', p.icao24], ['hex', p.icao24],
                                    p.registration && ['registration', p.registration],
                                    typecode       && ['typecode',      typecode],
                                    typecode       && ['type_code',     typecode],
                                    p.operator     && ['operator',      p.operator],
                                    p.operator     && ['airline',       p.operator],
                                    p.description  && ['description',   p.description],
                                    p.year         && ['year',          p.year],
                                ].filter(Boolean)),
                            },
                            upsert: true,
                        },
                    };
                });
            if (writebackOps.length > 0) Aircraft.bulkWrite(writebackOps, { ordered: false })
                .catch(err => logger.warn('SYNC', `Aircraft writeback failed: ${err.message}`));

            // Phase 2: Fill missing typecode from Aircraft DB
            const icaoList = finalStates.map(p => p.icao24);
            const [dbMeta, dbReg] = await Promise.all([
                Aircraft.find({ icao24: { $in: icaoList } }, { icao24: 1, typecode: 1 }),
                Aircraft.find(
                    { icao24: { $in: finalStates.filter(p => !p.registration).map(p => p.icao24) } },
                    { icao24: 1, registration: 1, owner: 1, operatorCallsign: 1 }
                ),
            ]);
            const metaMap = new Map(dbMeta.map(m => [m.icao24.toLowerCase(), m.typecode]));
            const regMap  = new Map(dbReg.map(r => [r.icao24.toLowerCase(), r]));

            let enrichedCount = 0;
            finalStates.forEach(p => {
                const k = p.icao24.toLowerCase();
                let tc = isValidTypecode(p.typecode) ? p.typecode : null;
                if (!tc && isValidTypecode(metaMap.get(k))) tc = metaMap.get(k);
                if (!tc && aircraftMetadataIndex?.has(k)) {
                    const idxTc = aircraftMetadataIndex.get(k);
                    if (isValidTypecode(idxTc)) tc = idxTc;
                    if (p.callsign && p.callsign !== 'UNKNOWN') triggerBackgroundResolution(k, p.callsign);
                }
                if (tc) { p.typecode = tc; enrichedCount++; }
                const reg = regMap.get(k);
                if (reg) {
                    if (!p.registration && reg.registration) p.registration = reg.registration;
                    if (!p.operator && (reg.owner || reg.operatorCallsign))
                        p.operator = reg.owner || reg.operatorCallsign;
                }
                // Mictronics has 73%/76%/99.9% operator/model/registration coverage
                // (vs the in-memory AircraftStore's ~4% operator coverage above,
                // which only ever gets populated from the live ADS-B ownOp field).
                // This was previously only queried on a single-plane detail click
                // (getCompleteDetailsInternal) — every plane in the map-wide bbox
                // view showed no airline at all. A lookup here is a local indexed
                // SQLite read (~6μs each; 7,000 planes ≈ 44ms measured), nowhere
                // near expensive enough to justify skipping it map-wide.
                if (!p.operator || !p.model || !isValidTypecode(p.typecode)) {
                    const mict = MictronicsDb.lookup(k);
                    if (mict) {
                        if (!p.operator && mict.operator) p.operator = mict.operator;
                        if (!p.model && mict.model) p.model = mict.model;
                        if (!isValidTypecode(p.typecode) && isValidTypecode(mict.typecode)) p.typecode = mict.typecode;
                    }
                }
            });

            // Phase 3: Ingest TrackPoints
            await ingestTrackPoints(finalStates, Math.floor(Date.now() / 1000));

            if (ingestionStats.totalBatches % 10 === 0 && ingestionStats.totalBatches > 0) {
                logger.info('INGEST', `Cumulative: ${ingestionStats.totalPoints.toLocaleString()} pts | ${ingestionStats.totalBatches} batches | sessions: ${activeSessions.size} active`);
            }

        } catch (e) {
            logger.warn('SYNC', `enrichAndIngest error: ${e.message}`);
        } finally {
            _enrichGuard.exit();
        }
    }

    return { fetchGlobalBaseline, enrichAndIngest };
}

module.exports = { createPollers };
