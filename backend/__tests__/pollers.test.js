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
