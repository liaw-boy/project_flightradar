'use strict';
/**
 * Unit test for the total-outage alert in services/pollers.js
 * fetchGlobalBaseline — escalates to an ERROR-level log only after
 * adsb.fi-v3 + the adsb.lol fallback have BOTH failed for several consecutive
 * cycles (not on a single transient miss), and is throttled so a
 * sustained outage doesn't spam the log every 5s.
 *
 * Mocks global.fetch so every upstream call fails.
 *
 * [2026-09] A third fallback tier (OpenSky) used to sit behind adsb.lol/
 * adsb.fi-snap and was injected here as a mocked fetchOpenSkyBaselineFallback
 * — removed along with the rest of the OpenSky integration (its API is
 * dead). "Total outage" is now strictly a two-source check.
 */
const logger = require('../logger');
const { getGlobalPlanesCache, sourceHealth } = require('../state/appState');
const { createPollers } = require('../services/pollers');
const { cbReset } = require('../services/circuitBreaker');

describe('fetchGlobalBaseline total-outage alert', () => {
    let errorSpy;
    let originalFetch;

    beforeEach(() => {
        for (const k of Object.keys(sourceHealth)) delete sourceHealth[k];
        errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
        jest.spyOn(logger, 'warn').mockImplementation(() => {});
        jest.spyOn(logger, 'info').mockImplementation(() => {});
        jest.spyOn(logger, 'debug').mockImplementation(() => {});
        originalFetch = global.fetch;
        global.fetch = jest.fn().mockRejectedValue(new Error('fetch failed'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
        jest.restoreAllMocks();
    });

    function makePollers() {
        return createPollers({
            normalizeAcRecord: p => p,
            ingestTrackPoints: jest.fn().mockResolvedValue(undefined),
            triggerBackgroundResolution: () => {},
            regionRequestGapMs: 0,
        });
    }

    test('does not alert on a single failed cycle', async () => {
        const { fetchGlobalBaseline } = makePollers();
        await fetchGlobalBaseline();

        // Feeder-only / no-free-API sources must never be called (they only 403).
        expect(global.fetch.mock.calls.some(c => /\/v2\/snapshot|airplanes\.live/.test(String(c[0])))).toBe(false);

        const alerts = errorSpy.mock.calls.filter(c => c[0] === 'ALERT');
        expect(alerts).toHaveLength(0);
        expect(getGlobalPlanesCache().stale).toBe(true);
    });

    test('alerts once total outage reaches the consecutive-cycle threshold', async () => {
        const { fetchGlobalBaseline } = makePollers();

        // Threshold is 8 cycles (~120s at the current 15s poll interval) —
        // see the rationale comment in pollers.js next to
        // TOTAL_OUTAGE_ALERT_THRESHOLD / GLOBAL_BASELINE_INTERVAL_SEC.
        for (let i = 0; i < 7; i++) await fetchGlobalBaseline();
        expect(errorSpy.mock.calls.filter(c => c[0] === 'ALERT')).toHaveLength(0);

        await fetchGlobalBaseline(); // 8th consecutive total-outage cycle — threshold
        const alerts = errorSpy.mock.calls.filter(c => c[0] === 'ALERT');
        expect(alerts).toHaveLength(1);
        expect(alerts[0][1]).toMatch(/dark for 120s\+/);
    });

    test('does not re-alert every cycle while the outage persists (throttled)', async () => {
        const { fetchGlobalBaseline } = makePollers();
        for (let i = 0; i < 12; i++) await fetchGlobalBaseline(); // past the 8-cycle threshold, then some more

        const alerts = errorSpy.mock.calls.filter(c => c[0] === 'ALERT');
        expect(alerts).toHaveLength(1); // throttle window (5 min) hasn't elapsed
    });

    test('outage counter resets once a source recovers — no alert on the next isolated blip', async () => {
        // Cycle 1: adsb.fi-v3 (first circle) and the adsb.lol fallback both
        // reject, tripping both breakers. Cycle 2: both breakers are open, so
        // nothing is fetched. adsb.fi-v3's breaker is then reset (simulating its
        // cooldown elapsing) and cycle 3 succeeds for every circle. Cycle 4:
        // adsb.fi-v3 fails again; adsb.lol is still inside its 4-min spacing,
        // so this is outage cycle 1 again, not the 4th consecutive one.
        let mode = 'fail';
        global.fetch = jest.fn(async (url) => {
            if (mode === 'fail' || !String(url).includes('adsb.fi')) throw new Error('fetch failed');
            return { ok: true, json: async () => ({ ac: [{ icao24: 'abc123', lat: 25, lng: 121 }], now: Date.now() }) };
        });
        const { fetchGlobalBaseline } = makePollers();

        await fetchGlobalBaseline(); // outage cycle 1
        await fetchGlobalBaseline(); // outage cycle 2 — breakers open, no new fetch attempts
        cbReset('adsb.fi-v3', 0, 0); // simulate adsb.fi-v3's cooldown having elapsed naturally
        mode = 'ok';
        await fetchGlobalBaseline(); // recovers — counter resets
        cbReset('adsb.fi-v3', 0, 0);
        mode = 'fail';
        // 7 more failed cycles: still under the 8-cycle threshold only if the
        // recovery really reset the counter (2 + 7 would cross it otherwise).
        for (let i = 0; i < 7; i++) await fetchGlobalBaseline();

        const alerts = errorSpy.mock.calls.filter(c => c[0] === 'ALERT');
        expect(alerts).toHaveLength(0);
    });

    test('regional baseline keeps only in-coverage planes and dedupes overlapping circles', async () => {
        const { masterStateMap } = require('../state/appState');
        masterStateMap.clear();
        global.fetch = jest.fn(async (url) => {
            if (!String(url).includes('adsb.fi')) throw new Error('unexpected upstream');
            return { ok: true, json: async () => ({ now: Date.now(), ac: [
                { icao24: 'aaa001', lat: 25.08, lng: 121.23 },  // over Taiwan
                { icao24: 'aaa002', lat: 35.55, lng: 139.78 },  // over Tokyo
                { icao24: 'bbb001', lat: 37.46, lng: 126.44 },  // over Seoul — out
                { icao24: 'bbb002', lat: 31.14, lng: 121.80 },  // over Shanghai — out
            ] }) };
        });
        const { fetchGlobalBaseline } = makePollers();
        await fetchGlobalBaseline();

        const adsbFiCalls = global.fetch.mock.calls.filter(c => String(c[0]).includes('adsb.fi'));
        expect(adsbFiCalls).toHaveLength(6); // one per coverage circle
        expect(global.fetch.mock.calls.some(c => String(c[0]).includes('snapshot'))).toBe(false);
        expect([...masterStateMap.keys()].sort()).toEqual(['aaa001', 'aaa002']);
    });
});

test('afterRegion runs once after a good round, with the time spent, and not after a dark one', async () => {
    for (const k of Object.keys(sourceHealth)) delete sourceHealth[k];
    const originalFetch = global.fetch;
    const afterRegion = jest.fn().mockResolvedValue(undefined);
    const { fetchGlobalBaseline } = createPollers({
        normalizeAcRecord: p => p, ingestTrackPoints: jest.fn().mockResolvedValue(undefined),
        triggerBackgroundResolution: () => {}, regionRequestGapMs: 0, afterRegion,
    });
    try {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ now: Date.now(), ac: [{ icao24: 'abc123', lat: 24, lng: 121 }] }) });
        await fetchGlobalBaseline();
        expect(afterRegion).toHaveBeenCalledTimes(1);
        expect(afterRegion.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
        global.fetch = jest.fn().mockRejectedValue(new Error('fetch failed'));
        await fetchGlobalBaseline();
        expect(afterRegion).toHaveBeenCalledTimes(1);
    } finally {
        global.fetch = originalFetch;
    }
});

describe('a region adsb.fi misses is filled from adsb.lol', () => {
    const { QUERY_CIRCLES } = require('../services/coverageArea');
    let originalFetch, now, nowSpy;
    const circleOf = url => QUERY_CIRCLES.find(c => String(url).includes(`/lat/${c.lat}/lon/${c.lon}/`))?.name;
    const reply = url => ({ ok: true, json: async () => {
        const c = QUERY_CIRCLES.find(x => x.name === circleOf(url));
        return { now: Date.now(), ac: [{ icao24: `${String(url).includes('adsb.lol') ? 'b' : 'a'}0000${QUERY_CIRCLES.indexOf(c)}`, lat: 24, lng: 121 }] };
    } });
    const calls = host => global.fetch.mock.calls.map(c => String(c[0])).filter(u => u.includes(host));
    const poller = () => createPollers({
        normalizeAcRecord: p => p, ingestTrackPoints: jest.fn().mockResolvedValue(undefined),
        triggerBackgroundResolution: () => {}, regionRequestGapMs: 0,
    }).fetchGlobalBaseline;

    beforeEach(() => {
        for (const k of Object.keys(sourceHealth)) delete sourceHealth[k];
        require('../state/appState').masterStateMap.clear();
        for (const m of ['error', 'warn', 'info', 'debug']) jest.spyOn(logger, m).mockImplementation(() => {});
        now = 1_800_000_000_000;
        nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
        originalFetch = global.fetch;
    });
    afterEach(() => { global.fetch = originalFetch; nowSpy.mockRestore(); jest.restoreAllMocks(); });

    const down = host => jest.fn(async url => { if (String(url).includes(host)) throw new Error('HTTP 503'); return reply(url); });
    const run = async (round, seconds, step = 15) => { for (let t = 0; t < seconds; t += step) { now += step * 1000; await round(); } };
    const states = () => require('../state/appState').masterStateMap;

    test('never asks for more than the 250 NM both providers allow', async () => {
        global.fetch = down('adsb.fi');
        await run(poller(), 30);
        expect(calls('adsb.lol')).toHaveLength(QUERY_CIRCLES.length);
        for (const [u] of global.fetch.mock.calls) expect(Number(String(u).match(/dist\/(\d+)/)[1])).toBeLessThanOrEqual(250);
        expect(states().size).toBe(QUERY_CIRCLES.length);
    });

    test('one failing region neither stops the others nor costs them a fallback request', async () => {
        global.fetch = jest.fn(async url => {
            if (String(url).includes('adsb.fi') && circleOf(url) === 'taiwan') throw new Error('HTTP 503');
            return reply(url);
        });
        const round = poller();
        await run(round, 15);
        expect(calls('adsb.fi')).toHaveLength(QUERY_CIRCLES.length);
        expect(calls('adsb.lol')).toHaveLength(0); // a short blip is free
        await run(round, 600);
        expect(new Set(calls('adsb.lol').map(circleOf))).toEqual(new Set(['taiwan']));
        expect(calls('adsb.fi')).toHaveLength(QUERY_CIRCLES.length * 41); // never backed off
    });

    test('two failing regions do not starve the ones after them', async () => {
        global.fetch = jest.fn(async url => {
            if (String(url).includes('adsb.fi') && ['taiwan', 'ryukyu'].includes(circleOf(url))) throw new Error('HTTP 503');
            return reply(url);
        });
        await run(poller(), 60);
        expect(new Set(calls('adsb.fi').map(circleOf)).size).toBe(QUERY_CIRCLES.length);
    });

    test('a 4xx stops the round at once and backs off', async () => {
        global.fetch = jest.fn(async url => String(url).includes('adsb.fi') ? { ok: false, status: 429 } : reply(url));
        await run(poller(), 60);
        expect(calls('adsb.fi')).toHaveLength(1);
    });

    test.each([['no ac list', {}], ['an error body', { error: 'x' }], ['null', null], ['no aircraft anywhere', { ac: [] }]])(
        'adsb.fi answering 200 with %s counts as missed', async (_name, body) => {
            global.fetch = jest.fn(async url => String(url).includes('adsb.fi') ? { ok: true, json: async () => body } : reply(url));
            await run(poller(), 30);
            expect(calls('adsb.lol')).toHaveLength(QUERY_CIRCLES.length);
        });

    test('one malformed record does not cost its region', async () => {
        global.fetch = jest.fn(async url => {
            const r = await reply(url).json();
            return { ok: true, json: async () => ({ ...r, ac: [{ hex: 42 }, null, ...r.ac] }) };
        });
        const round = createPollers({
            normalizeAcRecord: p => { if (p.hex) p.hex.toLowerCase(); return p; }, ingestTrackPoints: jest.fn().mockResolvedValue(undefined),
            triggerBackgroundResolution: () => {}, regionRequestGapMs: 0,
        }).fetchGlobalBaseline;
        await run(round, 60);
        expect(states().size).toBe(QUERY_CIRCLES.length);
        expect(calls('adsb.lol')).toHaveLength(0);
    });

    test('asks adsb.lol for one region at most once a minute, but retries a failure sooner', async () => {
        global.fetch = down('adsb.fi');
        const round = poller();
        await run(round, 75);
        expect(calls('adsb.lol')).toHaveLength(QUERY_CIRCLES.length);
        await run(round, 15);
        expect(calls('adsb.lol')).toHaveLength(QUERY_CIRCLES.length * 2);

        global.fetch = down('adsb.'); // both down
        await run(round, 60);
        const failed = calls('adsb.lol').length;
        global.fetch = down('adsb.fi');
        await run(round, 15);
        expect(failed).toBeGreaterThan(0);
        expect(calls('adsb.lol').length).toBeGreaterThan(0);
    });

    test('never passes 300 requests in any 24 h, midnight included, and keeps the last 100 for Taiwan', async () => {
        now = Date.UTC(2027, 0, 15, 22, 0, 0);
        global.fetch = down('adsb.fi');
        const asked = [];
        const inner = global.fetch;
        global.fetch = jest.fn(async url => { if (String(url).includes('adsb.lol')) asked.push([now, circleOf(url)]); return inner(url); });
        await run(poller(), 30 * 3600, 60);
        for (const [t] of asked) expect(asked.filter(([x]) => x > t - 86_400_000 && x <= t).length).toBeLessThanOrEqual(300);
        const firstDay = asked.filter(([t]) => t < asked[0][0] + 86_400_000);
        expect(firstDay.filter(([, c]) => c !== 'taiwan').length).toBeLessThanOrEqual(200);
        expect(firstDay.slice(200).every(([, c]) => c === 'taiwan')).toBe(true);
        expect(asked.length).toBeGreaterThan(300); // the allowance comes back after 24 h
    });

    test('a region that failed on adsb.lol is retried within the minute', async () => {
        global.fetch = jest.fn(async url => {
            if (circleOf(url) === 'taiwan') throw new Error('HTTP 503');
            return reply(url);
        });
        await run(poller(), 75);
        expect(calls('adsb.lol').length).toBeGreaterThan(1);
        expect(new Set(calls('adsb.lol').map(circleOf))).toEqual(new Set(['taiwan']));
    });

    test('says once, not every minute, that the allowance for the other regions is used up', async () => {
        global.fetch = down('adsb.fi');
        await run(poller(), 90 * 60);
        expect(logger.warn.mock.calls.filter(c => /allowance used up/.test(c[1]))).toHaveLength(1);
    });

    test('one region adsb.lol keeps failing does not block the others', async () => {
        global.fetch = jest.fn(async url => {
            if (String(url).includes('adsb.fi') || circleOf(url) === 'ryukyu') throw new Error('HTTP 503');
            return reply(url);
        });
        await run(poller(), 5 * 60);
        expect(new Set(calls('adsb.lol').map(circleOf)).size).toBe(QUERY_CIRCLES.length);
        expect(states().size).toBe(QUERY_CIRCLES.length - 1);
    });

    test.each([['an hour fast', 3_600_000], ['missing', NaN]])('a source clock that is %s is replaced by ours', async (_name, skew) => {
        const seen = [];
        global.fetch = jest.fn(async url => ({ ok: true, json: async () => ({ ...await reply(url).json(), now: now + skew }) }));
        await createPollers({
            normalizeAcRecord: (p, sourceNow) => { seen.push(sourceNow); return p; }, ingestTrackPoints: jest.fn().mockResolvedValue(undefined),
            triggerBackgroundResolution: () => {}, regionRequestGapMs: 0,
        }).fetchGlobalBaseline();
        expect(new Set(seen)).toEqual(new Set([now]));
    });

    test('no outage alert while the fallback keeps the map alive', async () => {
        global.fetch = down('adsb.fi');
        await run(poller(), 20 * 60);
        expect(logger.error).not.toHaveBeenCalled();
        expect(states().size).toBe(QUERY_CIRCLES.length);
    });
});
