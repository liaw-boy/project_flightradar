'use strict';
const { createPhotoCache } = require('../services/photoCache');

let clock, upstream;
const fakeRes = () => ({ statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; }, status(s) { this.statusCode = s; return this; }, json(b) { this.body = b; return this; } });
function get(cache, icao24, reg, answer) {
    const res = fakeRes();
    cache({ params: { icao24 }, query: { reg } }, res, () => upstream.push(() => { res.statusCode = answer.status || 200; res.json(answer.body); }));
    return res;
}
beforeEach(() => { clock = 0; upstream = []; });
const make = opts => createPhotoCache({ now: () => clock, ttlMs: 100, emptyTtlMs: 10, ...opts });

test('requests at the same time and afterwards share one upstream lookup', () => {
    const c = make();
    const a = get(c, 'abc123', 'X-1', { body: [{ id: 1 }] }), b = get(c, 'ABC123', 'X-1', {});
    expect(upstream).toHaveLength(1);
    upstream[0]();
    expect([a.body, b.body, get(c, 'abc123', 'X-1', {}).body]).toEqual([[{ id: 1 }], [{ id: 1 }], [{ id: 1 }]]);
    expect(upstream).toHaveLength(1);
    clock = 101;
    get(c, 'abc123', 'X-1', {});
    expect(upstream).toHaveLength(2);
});

test('"no photo" is remembered briefly; an error is passed on but not remembered', () => {
    const c = make();
    get(c, 'abc123', '', { body: [] }); upstream[0]();
    clock = 9; get(c, 'abc123', '', {});
    expect(upstream).toHaveLength(1);
    clock = 11;
    get(c, 'abc123', '', { status: 500, body: { error: 'x' } });
    const waiter = get(c, 'abc123', '', {});
    upstream[1]();
    expect(waiter.statusCode).toBe(500);
    get(c, 'abc123', '', {});
    expect(upstream).toHaveLength(3);
});

test('bad ids never reach upstream, and the cache stays bounded', () => {
    const c = make({ max: 1 });
    expect(get(c, '../x', '', {}).statusCode).toBe(400);
    expect(upstream).toHaveLength(0);
    get(c, 'aaaaaa', '', { body: [1] }); upstream[0]();
    get(c, 'bbbbbb', '', { body: [1] }); upstream[1]();
    get(c, 'aaaaaa', '', {});
    expect(upstream).toHaveLength(3);
});
