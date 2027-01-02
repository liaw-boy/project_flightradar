'use strict';
// Special-livery tracker behind GET /api/liveries and page-liveries.html.
//  - position: one adsb.fi request a minute for the whole list (data/liveries.json),
//    so aircraft are found worldwide, not only inside the map's coverage circles
//  - last flight: that poll, or the site's own flight_sessions, whichever is newer
//  - next flight: an ESTIMATE from which flight usually follows the current one
//    in the recorded sessions. It is not an airline schedule.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('../logger');
const { cbOpen, cbTrip, cbReset } = require('./circuitBreaker');
const { normalizeAcRecord } = require('./planeSources');
const { lookupExternalRoute, createMissCache } = require('./externalRoute');
const { upstreamUserAgent } = require('../utils/userAgent');
const { inCoverage } = require('./coverageArea');
const AIRPORT_NAMES = require('../data/airportNames.json');
const { emptyChanges, mergeList, readChanges, readSeed } = require('./liveryList');

const HOUR = 60 * 60_000;
const POLL_INTERVAL_MS = 60_000;
const LIVE_MS = 5 * 60_000;          // heard within this = current position
const SAME_FLIGHT_GAP_MS = 12 * HOUR; // same callsign again within this = one flight
const SESSION_TIMEOUT_MS = 20 * 60_000; // server.js session reaper
const LIST_RELOAD_MS = 10 * 60_000;
const MAX_ROUND_MS = 9_500;          // 9.5 + 1.1 gap + 3 timeout leaves 1.1 s before the next 15 s round
// Landing came a median 37 min after distance/800 km/h (7 arrivals, 2026-12-30).
const APPROACH_MS = 35 * 60_000;
const MAX_TURN_MS = 30 * HOUR;
const ROTATION_REFRESH_MS = 6 * HOUR;
const ROUTE_TTL_MS = 24 * HOUR;
const ROUTES_PER_ROUND = 5;
const SNAPSHOT_TTL_MS = 10_000;
const BREAKER_KEY = 'adsb.fi-livery'; // separate, so it never blocks the map's own feed
const CALLSIGN_RE = /^[A-Z]{3}\d[A-Z0-9]{0,4}$/;

/**
 * rows: [{ icao24, callsign, start }] sorted by icao24, start (ms).
 * Returns Map(callsign -> { next, n, share, turnMs }): the most common following flight.
 */
function buildRotations(rows) {
    const follows = new Map(); // callsign -> Map(next -> [turn ms])
    let prev = null;
    for (const r of rows) {
        if (prev && prev.icao24 === r.icao24) {
            if (prev.callsign === r.callsign && r.start - prev.last < SAME_FLIGHT_GAP_MS) { prev.last = r.start; continue; }
            if (r.start - prev.last < MAX_TURN_MS) {
                if (!follows.has(prev.callsign)) follows.set(prev.callsign, new Map());
                const m = follows.get(prev.callsign);
                if (!m.has(r.callsign)) m.set(r.callsign, []);
                m.get(r.callsign).push(r.start - prev.start);
            }
        }
        prev = { icao24: r.icao24, callsign: r.callsign, start: r.start, last: r.start };
    }
    const out = new Map();
    for (const [callsign, m] of follows) {
        let total = 0, best = null;
        for (const [next, turns] of m) {
            total += turns.length;
            if (!best || turns.length > best.turns.length) best = { next, turns };
        }
        const turns = best.turns.sort((a, b) => a - b);
        out.set(callsign, { next: best.next, n: turns.length, share: turns.length / total, turnMs: turns[turns.length >> 1] });
    }
    return out;
}

/**
 * flight: { callsign, startedAt, seenAt }. startedAt is when the flight entered the recorded area
 * (what turnMs is measured from), or null when it has not: then the flight is known but not the time.
 * Backtest with checkContinuity (5 days, 1,011 turns of this list): 'high' 89% right, 'low' 56%.
 */
function predictNext(rotations, flight, now) {
    const r = flight && rotations.get(flight.callsign);
    if (!r) return null;
    const at = flight.startedAt == null ? null : flight.startedAt + r.turnMs;
    if (at == null ? now - flight.seenAt > 12 * HOUR : now - at > 2 * HOUR) return null; // should have been seen by now
    return { callsign: r.next, at, confidence: r.n >= 3 && r.share >= 0.5 ? 'high' : 'low', turnMs: r.turnMs };
}

const CRUISE_KMH = 800;
function km(a, b) {
    const r = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
}
const flightMs = (a, b) => km(a, b) / CRUISE_KMH * HOUR;

/**
 * Sessions exist only for Taiwan + Japan airspace, so legs flown elsewhere are missing from them.
 * Drops a guess whose airports do not join up, and doubts one with room for an unseen round trip abroad.
 */
function checkContinuity(next, route, nextRoute) {
    if (!next) return null;
    if (!route || !nextRoute) return { ...next, confidence: 'low' };
    if (route.arr.icao !== nextRoute.dep.icao) return null;
    if (route.arr.lat == null || route.dep.lat == null || nextRoute.arr.lat == null) return { ...next, confidence: 'low' };
    const spare = next.turnMs - flightMs(route.dep, route.arr) - flightMs(nextRoute.dep, nextRoute.arr);
    return !inCoverage(route.arr.lat, route.arr.lng) && spare > 4 * HOUR ? { ...next, confidence: 'low' } : next;
}

const inTaiwan = airport => airport?.country === 'TW' || /^RC[A-Z]{2}$/.test(airport?.icao || '');
// Coming in from abroad; a domestic hop is already here.
const entersTaiwan = route => Boolean(route) && inTaiwan(route.arr) && !inTaiwan(route.dep);

function loadJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        if (e.code !== 'ENOENT') logger.warn('LIVERY', `unreadable ${path.basename(file)}: ${e.message}`);
        return fallback;
    }
}

function readLiveryList(firstTime, changesOf = readChanges) {
    const withChanges = changes => ({ list: mergeList(readSeed(), changes), listUpdatedAt: changes.updatedAt });
    try { return withChanges(changesOf()); } catch (e) {
        if (!firstTime) throw e;
        logger.warn('LIVERY', `starting without list changes: ${e.message}`);
        return withChanges(emptyChanges());
    }
}

function createLiveryTracker({
    db, vrs,
    readList = readLiveryList,
    stateFile = process.env.LIVERY_STATE_PATH || path.join(__dirname, '..', 'data', 'livery-state.json'),
    onInbound = () => {}, // (aircraft, estimated arrival ms or null), once per flight coming to Taiwan
    now = () => Date.now(), fetchImpl = (...a) => fetch(...a),
}) {
    let planes = [], listUpdatedAt = null, listReadAt = -Infinity;
    // The scheduled update writes a file; a bad one keeps the list already loaded.
    function reloadList() {
        if (now() - listReadAt < LIST_RELOAD_MS) return;
        listReadAt = now();
        try {
            const next = readList(planes.length === 0);
            planes = next.list.filter(a => /^[0-9a-f]{6}$/.test(a.icao24));
            listUpdatedAt = next.listUpdatedAt;
        } catch (e) {
            logger.warn('LIVERY', `list not reloaded: ${e.message}`);
        }
    }
    reloadList();

    // icao24 -> { callsign, startedAt, seenAt, lat, lng, altitude, heading, onGround }
    const seen = new Map(Object.entries(loadJson(stateFile, {}) || {}).filter(([k, v]) => /^[0-9a-f]{6}$/.test(k) && Number.isFinite(v?.seenAt)));
    const fetchedRoutes = new Map(); // callsign -> { dep, arr, at }, only flights the local route table lacks
    const routeMisses = createMissCache({ ttlMs: 6 * HOUR, max: 500, now });
    let rotations = new Map();
    let rotationsAt = -Infinity;
    let lastPollAt = -Infinity;
    let finishing = Promise.resolve();
    let lastOkAt = null;
    let resolving = false;

    const lastSessions = db.prepare(`SELECT callsign, start_time * 1000 AS start, end_time * 1000 AS end
        FROM flight_sessions WHERE icao24 = ? AND callsign GLOB '[A-Z][A-Z][A-Z][0-9]*' ORDER BY start_time DESC LIMIT 200`);
    // shortcut: full scan (~0.4 s for a week of sessions), 4x a day; move to a worker if retention grows.
    const allSessions = db.prepare(`SELECT icao24, callsign, start_time * 1000 AS start
        FROM flight_sessions WHERE callsign GLOB '[A-Z][A-Z][A-Z][0-9]*' ORDER BY icao24, start_time`);

    function record(p) {
        const old = seen.get(p.icao24);
        const heard = CALLSIGN_RE.test(p.callsign) ? p.callsign : null;
        // A blank callsign belongs to the flight already known; a malformed one tells us nothing.
        const callsign = heard || (!p.callsign && old && now() - old.seenAt < HOUR ? old.callsign : null);
        const sameFlight = old && old.callsign === callsign && now() - old.seenAt < SAME_FLIGHT_GAP_MS;
        const hasPos = typeof p.lat === 'number' && typeof p.lng === 'number'
            && (p.posTime == null || now() - p.posTime * 1000 < LIVE_MS);
        seen.set(p.icao24, {
            callsign, startedAt: sameFlight ? old.startedAt : now(), seenAt: now(), notified: old?.notified,
            // The last good fix is kept for this flight: reception usually fades position first.
            ...(hasPos ? { lat: p.lat, lng: p.lng, posAt: now() }
                : sameFlight ? { lat: old.lat, lng: old.lng, posAt: old.posAt } : { lat: null, lng: null, posAt: null }),
            altitude: p.altitude, heading: p.heading,
            // Some report no altitude at the gate. Without a speed (m/s) either, nothing changed.
            onGround: p.onGround || (!p.altitude && (p.velocity == null ? !sameFlight || old.onGround : p.velocity < 40)),
        });
    }

    function saveState() {
        // Same as circuitBreaker.js: unique name + 'wx' never follows a planted symlink.
        const tmp = `${stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        return fs.promises.writeFile(tmp, JSON.stringify(Object.fromEntries(seen)), { flag: 'wx', mode: 0o600 })
            .then(() => fs.promises.rename(tmp, stateFile))
            .catch(e => {
                logger.warn('LIVERY', `failed to save state: ${e.message}`);
                fs.promises.unlink(tmp).catch(() => {});
            });
    }

    // Called right after each regional round, so requests stay 1.1 s apart (adsb.fi: 1 req/s).
    async function poll({ gapMs = 1100, roundMs = 0 } = {}) {
        reloadList();
        if (planes.length === 0 || now() - lastPollAt < POLL_INTERVAL_MS) return;
        if (roundMs > MAX_ROUND_MS) return; // slow round: never delay the map's next one
        if (cbOpen(BREAKER_KEY) || cbOpen('adsb.fi-v3')) return;
        lastPollAt = now();
        if (gapMs > 0) await new Promise(r => setTimeout(r, gapMs));
        try {
            const r = await fetchImpl(`https://opendata.adsb.fi/api/v2/hex/${planes.map(a => a.icao24).join(',')}`, {
                headers: { 'User-Agent': upstreamUserAgent() }, signal: AbortSignal.timeout(3000),
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const data = await r.json();
            const known = new Set(planes.map(a => a.icao24));
            const heard = (Array.isArray(data?.ac) ? data.ac : [])
                .filter(a => typeof a?.hex === 'string' && typeof (a.flight ?? '') === 'string').map(a => normalizeAcRecord(a, data.now)).filter(p => known.has(p.icao24));
            heard.forEach(record);
            lastOkAt = now();
            cbReset(BREAKER_KEY, heard.length, 0);
        } catch (e) {
            cbTrip(BREAKER_KEY, e.message);
            logger.warn('LIVERY', `poll failed: ${e.message}`);
        }
        finishing = finishRound(); // in the background: must not hold up the next regional round
    }

    async function finishRound() {
        await resolveRoutes();
        let due = [];
        try { due = markInbound(); } catch (e) { logger.warn('LIVERY', `inbound check failed: ${e.message}`); }
        await saveState(); // before sending: a restart must not repeat a message
        for (const [a, eta] of due) {
            try { await onInbound(a, eta); } catch (e) { logger.warn('LIVERY', `inbound alert failed: ${e.message}`); }
        }
    }

    function markInbound() {
        const due = [];
        for (const plane of planes) {
            const a = describe(plane);
            if (a.toTaiwan !== 'now') continue;
            const live = seen.get(a.icao24);
            const old = live.notified;
            // 'at' follows the flight while it is inbound, so one longer than the gap is still one flight.
            live.notified = { callsign: a.flight.callsign, at: now() };
            // Another callsign within the hour is a glitch or a hostile feed, not another flight.
            if (old && now() - old.at < (old.callsign === a.flight.callsign ? SAME_FLIGHT_GAP_MS : HOUR)) continue;
            const { arr } = a.flight;
            const left = a.position && arr.lat != null ? flightMs(a.position, arr) : null;
            // First heard close in, part of the approach is already behind it.
            due.push([a, left == null ? null : a.position.at + left + Math.min(left, APPROACH_MS)]);
        }
        return due;
    }

    function recordedFlight(icao24) {
        const [last, ...older] = lastSessions.all(icao24);
        if (!last) return null;
        let startedAt = last.start; // a flight can be split into several sessions; its first one counts
        for (const s of older) {
            if (s.callsign !== last.callsign || startedAt - s.start >= SAME_FLIGHT_GAP_MS) break;
            startedAt = s.start;
        }
        // Sessions are closed SESSION_TIMEOUT_MS after the last signal.
        return { callsign: last.callsign, startedAt, open: last.end == null, seenAt: last.end == null ? last.start : Math.max(last.start, last.end - SESSION_TIMEOUT_MS) };
    }

    function currentFlight(icao24) {
        const recorded = recordedFlight(icao24);
        const live = seen.get(icao24);
        if (!live) return recorded;
        if (!live.callsign) {
            if (now() - live.seenAt >= LIVE_MS) return recorded;
            if (live.onGround) return recorded;
            // In the air without a callsign: an old session would name the wrong flight.
            return recorded?.open ? { ...recorded, seenAt: live.seenAt } : null;
        }
        if (recorded?.callsign === live.callsign && recorded.startedAt > live.startedAt - SAME_FLIGHT_GAP_MS) {
            return { ...recorded, seenAt: live.seenAt };
        }
        if (recorded && recorded.startedAt > live.seenAt) return recorded;
        return { callsign: live.callsign, startedAt: null, seenAt: live.seenAt };
    }

    function getRotations() {
        if (now() - rotationsAt >= ROTATION_REFRESH_MS) {
            rotations = buildRotations(allSessions.all());
            rotationsAt = now();
        }
        return rotations;
    }

    const airport = code => {
        const a = vrs.lookupAirport(code === 'VHHX' ? 'VHHH' : code); // adsbdb still files Hong Kong under Kai Tak's code
        return a ? { icao: a.icao, iata: a.iata, name: a.name, city: AIRPORT_NAMES[a.iata], country: a.country_iso, lat: a.lat, lng: a.lng }
            : { icao: code, iata: code, name: code, country: null, lat: null, lng: null };
    };

    function routeOf(callsign) {
        const local = vrs.lookup(callsign);
        if (local?.from && local?.to) return { dep: airport(local.from), arr: airport(local.to) };
        const f = fetchedRoutes.get(callsign);
        return f && now() - f.at < ROUTE_TTL_MS ? { dep: airport(f.dep), arr: airport(f.arr) } : null;
    }

    async function resolveRoutes() {
        if (resolving) return;
        resolving = true;
        try {
            const rot = getRotations();
            const wanted = new Set();
            for (const a of planes) {
                const f = currentFlight(a.icao24);
                if (f) wanted.add(f.callsign);
                const n = predictNext(rot, f, now());
                if (n) wanted.add(n.callsign);
            }
            for (const cs of fetchedRoutes.keys()) if (!wanted.has(cs)) fetchedRoutes.delete(cs);
            const missing = [...wanted].filter(cs => !routeOf(cs) && !routeMisses.has(cs)).slice(0, ROUTES_PER_ROUND);
            for (const cs of missing) {
                // adsbdb only: no AirLabs key, so background work never spends paid credit.
                const { route, definitive } = await lookupExternalRoute(cs, { fetchImpl });
                if (route) fetchedRoutes.set(cs, { dep: route.dep, arr: route.arr, at: now() });
                else if (definitive) routeMisses.add(cs);
            }
        } catch (e) {
            logger.warn('LIVERY', `route lookup failed: ${e.message}`);
        } finally {
            resolving = false;
        }
    }

    const feedStale = () => lastOkAt == null || now() - lastOkAt >= LIVE_MS;

    function describe(a) {
        const live = seen.get(a.icao24);
        const isLive = Boolean(live && now() - live.seenAt < LIVE_MS);
        const flight = currentFlight(a.icao24);
        const route = flight && routeOf(flight.callsign);
        const guess = predictNext(getRotations(), flight, now());
        const nextRoute = guess && routeOf(guess.callsign);
        const next = checkContinuity(guess, route, nextRoute);
        // 'unknown' = we could not ask; 'silent' = we asked and nobody hears it.
        const status = isLive ? (live.onGround ? 'ground' : 'flying') : feedStale() ? 'unknown' : 'silent';
        // Out of receiver range over the sea: still on its way until it should have landed.
        const enRoute = (status === 'flying' && live.altitude > 0) || (live && !live.onGround && live.lat != null && route?.arr.lat != null
            && live.callsign === flight.callsign && now() < live.posAt + flightMs(live, route.arr) + HOUR / 3);
        // At the gate abroad, already showing the flight that comes here.
        const boarding = status === 'ground' && entersTaiwan(route) && now() - live.posAt < LIVE_MS && live.lat != null && route.dep.lat != null
            && km(live, route.dep) < km(live, route.arr);
        return {
            ...a, source: undefined, status,
            position: live?.lat != null && (isLive ? now() - live.posAt < LIVE_MS : enRoute) ? { lat: live.lat, lng: live.lng, altitude: live.altitude || null, heading: live.heading, at: live.posAt } : null,
            flight: flight && { callsign: flight.callsign, seenAt: flight.seenAt, dep: route?.dep || null, arr: route?.arr || null },
            next: next && { callsign: next.callsign, at: next.at, confidence: next.confidence, dep: nextRoute?.dep || null, arr: nextRoute?.arr || null },
            toTaiwan: enRoute && entersTaiwan(route) ? 'now' : boarding || (next && entersTaiwan(nextRoute)) ? 'next' : null,
        };
    }

    // Shared by all visitors: building it costs ~10 ms of synchronous DB reads.
    let cached = null, cachedAt = -Infinity;
    function snapshot() {
        if (now() - cachedAt >= SNAPSHOT_TTL_MS) {
            cached = { updatedAt: lastOkAt, stale: feedStale(), listUpdatedAt, aircraft: planes.map(describe) };
            cachedAt = now();
        }
        return cached;
    }

    return { poll, snapshot, finished: () => finishing };
}

module.exports = { createLiveryTracker, buildRotations, predictNext, checkContinuity, readLiveryList };
