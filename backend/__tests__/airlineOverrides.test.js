'use strict';
const path = require('path');
const { applyAirlineOverrides, loadAirlineOverrides } = require('../db/airlineOverrides');

describe('applyAirlineOverrides', () => {
    test('applies valid ICAO entries and normalises a missing IATA to null', () => {
        const table = { TGW: { iata: 'TT', name: 'Outdated Name' } };
        const n = applyAirlineOverrides(table, { TGW: { iata: 'TR', name: 'Scoot' }, VJT: { iata: null, name: 'VistaJet' } });
        expect(n).toBe(2);
        expect(table.TGW).toEqual({ iata: 'TR', name: 'Scoot' });
        expect(table.VJT).toEqual({ iata: null, name: 'VistaJet' });
    });

    test('ignores comments, bad keys, prototype keys and bad values', () => {
        const table = {};
        const overrides = JSON.parse('{"_comment":"x","__proto__":{"name":"evil"},"abc":{"name":"lower"},"ABCD":{"name":"long"},"XYZ":{"iata":"XY"},"QQQ":null}');
        expect(applyAirlineOverrides(table, overrides)).toBe(0);
        expect(Object.keys(table)).toEqual([]);
        expect({}.name).toBeUndefined();
        expect(Object.getPrototypeOf(table)).toBe(Object.prototype);
    });

    test('a non-string IATA becomes null', () => {
        const table = {};
        applyAirlineOverrides(table, { ABC: { iata: 12, name: 'Example Air' } });
        expect(table.ABC).toEqual({ iata: null, name: 'Example Air' });
    });

    test('non-object input applies nothing', () => {
        expect(applyAirlineOverrides({}, null)).toBe(0);
        expect(applyAirlineOverrides({}, [{ name: 'x' }])).toBe(0);
    });
});

describe('loadAirlineOverrides', () => {
    const fakeFs = files => ({ existsSync: f => f in files, readFileSync: f => files[f] });

    test('a missing file is fine', () => {
        expect(loadAirlineOverrides('/x.json', {}, fakeFs({}))).toEqual({ applied: 0, error: null });
    });

    test('a malformed file reports an error and leaves the table alone', () => {
        const table = { JAL: { iata: 'JL', name: 'Japan Airlines' } };
        const r = loadAirlineOverrides('/x.json', table, fakeFs({ '/x.json': '{ not json' }));
        expect(r.applied).toBe(0);
        expect(r.error).toEqual(expect.any(String));
        expect(table).toEqual({ JAL: { iata: 'JL', name: 'Japan Airlines' } });
    });

    test('the shipped overrides file is valid and fixes TGW', () => {
        const table = {};
        const r = loadAirlineOverrides(path.join(__dirname, '..', 'data', 'airline_overrides.json'), table);
        expect(r.error).toBeNull();
        expect(r.applied).toBeGreaterThan(0);
        expect(table.TGW).toEqual({ iata: 'TR', name: 'Scoot' });
    });
});
