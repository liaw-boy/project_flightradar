import test from 'node:test';
import assert from 'node:assert/strict';
import { isPlausiblyOnRoute } from './routeCheck.js';

test('accepts detours and holding near short routes', () => {
    assert.equal(isPlausiblyOnRoute(1300, 950, 2100), true);
    assert.equal(isPlausiblyOnRoute(300, 250, 300), true);
});

test('rejects a plane far away from both airports', () => {
    assert.equal(isPlausiblyOnRoute(12500, 7400, 5400), false); // over Taiwan, route New York to Anchorage
});
