'use strict';
const { normalizeAcRecord } = require('../services/planeSources');

const base = { hex: 'ABC123', lat: 25, lon: 121, t: 'A21N', r: 'X-TEST', desc: 'AIRBUS A-321neo', seen_pos: 2 };

test('a normal record keeps its type and registration', () => {
    expect(normalizeAcRecord(base, 10_000)).toMatchObject({ icao24: 'abc123', typecode: 'A21N', registration: 'X-TEST', posTime: 8 });
});

test('text that is not a short string never reaches the store or a visitor', () => {
    const p = normalizeAcRecord({ ...base, t: { a: 1 }, r: 'x'.repeat(1e5), ownOp: ['y'], desc: 7 }, 10_000);
    expect(p).toMatchObject({ typecode: null, registration: null, operator: null, description: null });
});

test('a position cannot be newer than its source says now is', () => {
    expect(normalizeAcRecord({ ...base, seen_pos: -86400 }, 10_000).posTime).toBe(10);
});
