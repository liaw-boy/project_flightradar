'use strict';
// External route lookup (adsbdb, then AirLabs) shared by /api/route/:icao24
// and /api/route/external, with the AirLabs budgets and the miss cache both
// routes use. Lives here (not in server.js) so the quota and miss-cache rules
// can be unit-tested.

// Upstream answers are stored and shown to every visitor — only accept
// something shaped like an IATA/ICAO airport code.
const AIRPORT_CODE_RE = /^[A-Z0-9]{3,4}$/;
const isAirportCode = code => typeof code === 'string' && AIRPORT_CODE_RE.test(code);

// AirLabs' free plan is ~1,000 requests/month; cap calls per UTC day.
function createDailyBudget(limit, now = () => Date.now()) {
    let day = '';
    let used = 0;
    return {
        take() {
            const today = new Date(now()).toISOString().slice(0, 10);
            if (today !== day) { day = today; used = 0; }
            if (used >= limit) return false;
            used++;
            return true;
        },
    };
}

// Same, but per caller (client IP), so one caller can't spend the whole
// site's daily budget. Past `maxKeys` callers in a day, new callers are
// refused rather than letting the map grow without bound.
function createPerKeyDailyBudget(limit, { maxKeys = 10000, now = () => Date.now() } = {}) {
    let day = '';
    const used = new Map();
    return {
        take(key) {
            const today = new Date(now()).toISOString().slice(0, 10);
            if (today !== day) { day = today; used.clear(); }
            const n = used.get(key) || 0;
            if (n >= limit) return false;
            if (n === 0 && used.size >= maxKeys) return false;
            used.set(key, n + 1);
            return true;
        },
    };
}

// Remembers callsigns no source knows, so they don't go upstream again for a while.
function createMissCache({ ttlMs, max, now = () => Date.now() }) {
    const misses = new Map(); // insertion-ordered → oldest evicted first
    return {
        has(key) {
            const at = misses.get(key);
            return at !== undefined && now() - at < ttlMs;
        },
        add(key) {
            misses.delete(key);
            misses.set(key, now());
            if (misses.size > max) misses.delete(misses.keys().next().value);
        },
        get size() { return misses.size; },
    };
}

/**
 * Asks adsbdb (free) first and AirLabs (paid, budgeted) only as a last resort.
 * `accept(dep, arr)` can veto a route (e.g. one that contradicts where the
 * aircraft is sitting); a vetoed adsbdb route falls through to AirLabs.
 * Returns { route: { dep, arr, source } | null, definitive }. `definitive` is
 * true only when every source asked actually answered "no route" — a timeout,
 * an exhausted budget, a vetoed or malformed route is not, so callers must
 * not cache it as a miss.
 */
async function lookupExternalRoute(callsign, { fetchImpl = fetch, airlabsKey, budget, accept = () => true }) {
    let adsbdbAnswered = false;
    let airlabsAnswered = !airlabsKey; // not configured — nothing more to ask
    let rejected = false;
    const usable = (dep, arr) => {
        if (isAirportCode(dep) && isAirportCode(arr) && accept(dep, arr)) return true;
        rejected = true;
        return false;
    };

    try {
        const res = await fetchImpl(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`, {
            headers: { 'User-Agent': 'AEROSTRAT/12.0' },
            signal: AbortSignal.timeout(4000),
        });
        adsbdbAnswered = res.ok || res.status === 404;
        if (res.ok) {
            const fl = (await res.json())?.response?.flightroute;
            const dep = fl?.origin?.icao_code;
            const arr = fl?.destination?.icao_code;
            if (dep && arr && usable(dep, arr)) {
                return { route: { dep, arr, source: 'adsbdb' }, definitive: true };
            }
        }
    } catch (_) { /* timeout — skip */ }

    if (airlabsKey && budget.take()) {
        try {
            const res = await fetchImpl(
                `https://airlabs.co/api/v9/flights?flight_icao=${encodeURIComponent(callsign)}&api_key=${encodeURIComponent(airlabsKey)}`,
                { signal: AbortSignal.timeout(5000) }
            );
            airlabsAnswered = res.ok;
            if (res.ok) {
                const flight = (await res.json())?.response?.[0];
                if (flight) {
                    const dep = flight.dep_icao || flight.dep_iata;
                    const arr = flight.arr_icao || flight.arr_iata;
                    if (usable(dep, arr)) {
                        return { route: { dep, arr, source: 'airlabs_api' }, definitive: true };
                    }
                }
            }
        } catch (_) { /* timeout — skip */ }
    }

    return { route: null, definitive: adsbdbAnswered && airlabsAnswered && !rejected };
}

/**
 * What both route handlers call: skips callsigns already known to be misses,
 * spends AirLabs credit only when both the site-wide and the per-client
 * budget allow it, and remembers definitive misses.
 * Returns { route, missCached }.
 */
function createExternalRouteResolver({ budget, clientBudget, misses, getAirlabsKey, fetchImpl }) {
    return {
        async resolve(callsign, { clientKey, accept } = {}) {
            if (misses.has(callsign)) return { route: null, missCached: true };
            const { route, definitive } = await lookupExternalRoute(callsign, {
                fetchImpl,
                airlabsKey: getAirlabsKey(),
                budget: { take: () => clientBudget.take(clientKey) && budget.take() },
                accept,
            });
            if (!route && definitive) misses.add(callsign);
            return { route, missCached: false };
        },
    };
}

module.exports = {
    isAirportCode,
    createDailyBudget,
    createPerKeyDailyBudget,
    createMissCache,
    lookupExternalRoute,
    createExternalRouteResolver,
};
