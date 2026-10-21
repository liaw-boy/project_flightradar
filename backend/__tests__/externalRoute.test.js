'use strict';
const {
    isAirportCode, createDailyBudget, createPerKeyDailyBudget, createMissCache, lookupExternalRoute, createExternalRouteResolver,
} = require('../services/externalRoute');

const DAY = 24 * 60 * 60 * 1000;
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const ADSBDB_ROUTE = { response: { flightroute: { origin: { icao_code: 'RCTP' }, destination: { icao_code: 'RJTT' } } } };

describe('createDailyBudget', () => {
    test('allows `limit` calls per UTC day, then refuses until the next day', () => {
        let now = Date.UTC(2026, 0, 1, 10);
        const budget = createDailyBudget(2, () => now);
        expect([budget.take(), budget.take(), budget.take()]).toEqual([true, true, false]);
        now += DAY;
        expect(budget.take()).toBe(true);
    });
});

describe('createPerKeyDailyBudget', () => {
    test('limits each key separately and resets the next UTC day', () => {
        let now = Date.UTC(2026, 0, 1, 10);
        const budget = createPerKeyDailyBudget(2, { now: () => now });
        expect([budget.take('a'), budget.take('a'), budget.take('a')]).toEqual([true, true, false]);
        expect(budget.take('b')).toBe(true);
        now += DAY;
        expect(budget.take('a')).toBe(true);
    });

    test('refuses new keys past maxKeys but keeps serving known ones', () => {
        const budget = createPerKeyDailyBudget(3, { maxKeys: 2 });
        expect([budget.take('a'), budget.take('b'), budget.take('c')]).toEqual([true, true, false]);
        expect(budget.take('a')).toBe(true);
    });
});

describe('isAirportCode', () => {
    test('accepts 3–4 character codes only', () => {
        expect(['RCTP', 'TPE', 'K1G4'].every(isAirportCode)).toBe(true);
        expect(['N/A', '---', 'rctp', 'RC', 'RCTPX', '<b>', undefined, 123].some(isAirportCode)).toBe(false);
    });
});

describe('createMissCache', () => {
    test('remembers a miss until the TTL passes', () => {
        let now = 0;
        const misses = createMissCache({ ttlMs: 1000, max: 10, now: () => now });
        misses.add('ABC123');
        expect(misses.has('ABC123')).toBe(true);
        now = 999;
        expect(misses.has('ABC123')).toBe(true);
        now = 1000;
        expect(misses.has('ABC123')).toBe(false);
    });

    test('evicts the oldest entry beyond `max`', () => {
        const misses = createMissCache({ ttlMs: 1000, max: 2, now: () => 0 });
        ['AAA1', 'BBB2', 'CCC3'].forEach(k => misses.add(k));
        expect(misses.size).toBe(2);
        expect(misses.has('AAA1')).toBe(false);
        expect(misses.has('CCC3')).toBe(true);
    });
});

test('createMissCache: re-adding an entry makes it the newest', () => {
    const misses = createMissCache({ ttlMs: 1000, max: 2, now: () => 0 });
    misses.add('A'); misses.add('B'); misses.add('A'); misses.add('C');
    expect([misses.has('A'), misses.has('B'), misses.has('C')]).toEqual([true, false, true]);
});

describe('lookupExternalRoute', () => {
    const route = (handlers, opts = {}) => {
        const fetchImpl = jest.fn(async url => {
            const h = handlers.find(([re]) => re.test(url));
            if (!h) throw new Error('unexpected ' + url);
            return h[1](url);
        });
        const budget = opts.budget || createDailyBudget(5);
        return { fetchImpl, budget, run: cs => lookupExternalRoute(cs, { fetchImpl, budget, airlabsKey: opts.key, accept: opts.accept }) };
    };

    test('a free adsbdb hit never touches AirLabs', async () => {
        const t = route([[/adsbdb/, () => json(200, ADSBDB_ROUTE)]], { key: 'k' });
        expect(await t.run('CAL100')).toEqual({ route: { dep: 'RCTP', arr: 'RJTT', source: 'adsbdb' }, definitive: true });
        expect(t.fetchImpl).toHaveBeenCalledTimes(1);
    });

    test('adsbdb 404 and no AirLabs key is a definitive miss', async () => {
        const t = route([[/adsbdb/, () => json(404, {})]]);
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: true });
    });

    test('adsbdb 404 and an empty AirLabs answer is a definitive miss that spends one credit', async () => {
        const budget = createDailyBudget(1);
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(200, { response: [] })]], { key: 'k', budget });
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: true });
        expect(budget.take()).toBe(false);
    });

    test('an adsbdb timeout is not definitive', async () => {
        const t = route([[/adsbdb/, () => { throw new Error('timeout'); }]]);
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: false });
    });

    test('an exhausted budget skips AirLabs and is not definitive', async () => {
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(200, { response: [] })]], { key: 'k', budget: createDailyBudget(0) });
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: false });
        expect(t.fetchImpl.mock.calls.some(c => /airlabs/.test(c[0]))).toBe(false);
    });

    test('an AirLabs error is not definitive', async () => {
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(500, {})]], { key: 'k' });
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: false });
    });

    test('AirLabs is used as the last resort', async () => {
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(200, { response: [{ dep_icao: 'RJAA', arr_icao: 'RCTP' }] })]], { key: 'k' });
        expect(await t.run('JAL99')).toEqual({ route: { dep: 'RJAA', arr: 'RCTP', source: 'airlabs_api' }, definitive: true });
    });

    test('callsign and key are URL-encoded', async () => {
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(200, { response: [] })]], { key: 'a&b=c' });
        await t.run('AB C');
        const urls = t.fetchImpl.mock.calls.map(c => c[0]);
        expect(urls[0]).toContain('/callsign/AB%20C');
        expect(urls[1]).toContain('flight_icao=AB%20C&api_key=a%26b%3Dc');
    });

    test.each([500, 429])('an adsbdb %i is not definitive', async status => {
        const t = route([[/adsbdb/, () => json(status, {})]]);
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: false });
    });

    test('an adsbdb answer without both airports is a definitive miss', async () => {
        const partial = { response: { flightroute: { origin: { icao_code: 'RCTP' } } } };
        const t = route([[/adsbdb/, () => json(200, partial)]]);
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: true });
    });

    test('an AirLabs timeout is not definitive', async () => {
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => { throw new Error('timeout'); }]], { key: 'k' });
        expect(await t.run('ZZZ999')).toEqual({ route: null, definitive: false });
    });

    test('without an AirLabs key no budget is spent', async () => {
        const budget = createDailyBudget(1);
        const t = route([[/adsbdb/, () => json(404, {})]], { budget });
        await t.run('ZZZ999');
        expect(budget.take()).toBe(true);
    });

    test('AirLabs falls back to IATA codes', async () => {
        const t = route([[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(200, { response: [{ dep_iata: 'NRT', arr_iata: 'TPE' }] })]], { key: 'k' });
        expect((await t.run('JAL99')).route).toEqual({ dep: 'NRT', arr: 'TPE', source: 'airlabs_api' });
    });

    test('adsbdb is called with a User-Agent and a timeout', async () => {
        const t = route([[/adsbdb/, () => json(200, ADSBDB_ROUTE)]]);
        await t.run('CAL100');
        const opts = t.fetchImpl.mock.calls[0][1];
        expect(opts.headers['User-Agent']).toMatch(/\S/);
        expect(opts.signal).toBeInstanceOf(AbortSignal);
    });

    test('a vetoed adsbdb route falls through to AirLabs', async () => {
        const accept = dep => dep !== 'RCTP';
        const t = route([[/adsbdb/, () => json(200, ADSBDB_ROUTE)], [/airlabs/, () => json(200, { response: [{ dep_icao: 'RJAA', arr_icao: 'RCSS' }] })]], { key: 'k', accept });
        expect(await t.run('CAL100')).toEqual({ route: { dep: 'RJAA', arr: 'RCSS', source: 'airlabs_api' }, definitive: true });
    });

    test('a vetoed route with nothing better is not a definitive miss', async () => {
        const t = route([[/adsbdb/, () => json(200, ADSBDB_ROUTE)]], { accept: () => false });
        expect(await t.run('CAL100')).toEqual({ route: null, definitive: false });
    });

    test('malformed airport codes are not accepted from either source', async () => {
        const bad = { response: { flightroute: { origin: { icao_code: '<img>' }, destination: { icao_code: 'RJTT' } } } };
        const t = route([[/adsbdb/, () => json(200, bad)], [/airlabs/, () => json(200, { response: [{ dep_icao: 'RJAA' }] })]], { key: 'k' });
        expect(await t.run('CAL100')).toEqual({ route: null, definitive: false });
        expect(t.fetchImpl).toHaveBeenCalledTimes(2);
    });
});

describe('createExternalRouteResolver', () => {
    const setup = ({ handlers, key = 'k', limit = 5, clientLimit = 5 } = {}) => {
        const fetchImpl = jest.fn(async url => handlers.find(([re]) => re.test(url))[1](url));
        const budget = createDailyBudget(limit);
        const misses = createMissCache({ ttlMs: 60000, max: 100 });
        const resolver = createExternalRouteResolver({
            budget, clientBudget: createPerKeyDailyBudget(clientLimit), misses, getAirlabsKey: () => key, fetchImpl,
        });
        return { fetchImpl, budget, misses, resolver };
    };
    const MISS = [[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(200, { response: [] })]];
    const airlabsCalls = f => f.mock.calls.filter(c => /airlabs/.test(c[0])).length;

    test('a definitive miss is remembered and not looked up again', async () => {
        const t = setup({ handlers: MISS });
        expect(await t.resolver.resolve('ZZZ999')).toEqual({ route: null, missCached: false });
        expect(await t.resolver.resolve('ZZZ999')).toEqual({ route: null, missCached: true });
        expect(t.fetchImpl).toHaveBeenCalledTimes(2);
    });

    test('a non-definitive miss is not remembered', async () => {
        const t = setup({ handlers: [[/adsbdb/, () => json(503, {})], [/airlabs/, () => json(200, { response: [] })]] });
        await t.resolver.resolve('ZZZ999');
        expect(t.misses.has('ZZZ999')).toBe(false);
    });

    test('a hit is returned and not cached as a miss', async () => {
        const t = setup({ handlers: [[/adsbdb/, () => json(200, ADSBDB_ROUTE)]] });
        expect((await t.resolver.resolve('CAL100')).route).toEqual({ dep: 'RCTP', arr: 'RJTT', source: 'adsbdb' });
        expect(t.misses.size).toBe(0);
    });

    test('one client cannot spend more than its own daily share', async () => {
        const t = setup({ handlers: [[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(500, {})]], clientLimit: 2 });
        for (const cs of ['AA1', 'AA2', 'AA3']) await t.resolver.resolve(cs, { clientKey: 'ip-a' });
        expect(airlabsCalls(t.fetchImpl)).toBe(2);
        await t.resolver.resolve('AA4', { clientKey: 'ip-b' });
        expect(airlabsCalls(t.fetchImpl)).toBe(3);
    });

    test('the site-wide budget is shared across clients', async () => {
        const t = setup({ handlers: [[/adsbdb/, () => json(404, {})], [/airlabs/, () => json(500, {})]], limit: 2 });
        for (const [cs, ip] of [['AA1', 'a'], ['AA2', 'b'], ['AA3', 'c']]) await t.resolver.resolve(cs, { clientKey: ip });
        expect(airlabsCalls(t.fetchImpl)).toBe(2);
    });

    test('accept is passed through to the lookup', async () => {
        const t = setup({ handlers: [[/adsbdb/, () => json(200, ADSBDB_ROUTE)], [/airlabs/, () => json(200, { response: [] })]] });
        expect((await t.resolver.resolve('CAL100', { accept: () => false })).route).toBeNull();
    });
});
