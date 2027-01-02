import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMapView } from './mapView.js';

test('reads a position, with a default zoom', () => {
    assert.deepEqual(parseMapView('25.1', '121.5', null), { lat: 25.1, lng: 121.5, zoom: 10 });
    assert.deepEqual(parseMapView('0', '0', '7'), { lat: 0, lng: 0, zoom: 7 });
});

test('refuses values that crash or freeze the map', () => {
    for (const [lat, lng] of [['abc', '1'], ['1e999', '0'], ['0', '1e999'], ['0', '1e300'], ['NaN', 'NaN'], [null, null], ['', undefined]]) {
        assert.equal(parseMapView(lat, lng, '9'), null);
    }
    assert.equal(parseMapView('1', '1', '1e999').zoom, 18);
});
