import test from 'node:test';
import assert from 'node:assert/strict';
import { pickDetent } from './sheetSnap.js';

const sheet = { height: 700, peek: 200 }; // peek rests at y = 500

test('a slow release goes to the nearest stop', () => {
    assert.equal(pickDetent({ ...sheet, y: 200, velocity: 0 }), 'full');
    assert.equal(pickDetent({ ...sheet, y: 300, velocity: 0 }), 'peek');
    assert.equal(pickDetent({ ...sheet, y: 620, velocity: 0 }), 'closed');
});

test('a flick wins over the position', () => {
    assert.equal(pickDetent({ ...sheet, y: 450, velocity: -1.5 }), 'full');
    assert.equal(pickDetent({ ...sheet, y: 60, velocity: 2 }), 'peek');
});

test('a sheet without a peek only opens or closes', () => {
    assert.equal(pickDetent({ height: 500, y: 100, velocity: 0 }), 'full');
    assert.equal(pickDetent({ height: 500, y: 300, velocity: 0 }), 'closed');
});
