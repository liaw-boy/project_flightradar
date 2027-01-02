import test from 'node:test';
import assert from 'node:assert/strict';
import { overlayAction, readOverlay } from './overlayHistory.js';

const none = {}, a = { icao: 'abc123' }, b = { icao: 'def456' }, list = { panel: 'list' };

test('opening adds one entry, switching reuses it', () => {
    assert.equal(overlayAction(none, a, undefined), 'push');
    assert.equal(overlayAction(a, b, true), 'replace');
    assert.equal(overlayAction(list, a, true), 'replace');
});

test('selecting what the address already shows does not add an entry', () => {
    assert.equal(overlayAction(a, a, undefined), 'none');
    assert.equal(overlayAction(none, null, undefined), 'none');
});

test('closing goes back only when this site opened the layer', () => {
    assert.equal(overlayAction(a, null, true), 'back');
    assert.equal(overlayAction(a, null, undefined), 'replace');
});

test('reads the layer from the address', () => {
    assert.deepEqual(readOverlay('?icao=abc123'), { icao: 'abc123', panel: null });
});

test('ignores an aircraft code that is not one', () => {
    assert.equal(readOverlay('?icao=constructor').icao, null);
    assert.equal(readOverlay('?icao=ABC123').icao, 'abc123');
});

test('ignores a panel that does not exist', () => {
    assert.equal(readOverlay('?panel=nope').panel, null);
    assert.equal(readOverlay('?panel=settings').panel, 'settings');
});
