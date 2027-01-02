'use strict';
const fs = require('fs');
const path = require('path');
const { masterStateMap } = require('../state/appState');
const { liveMetadata } = require('../services/liveMetadata');

afterEach(() => masterStateMap.clear());

test('returns what the live feed knows, whatever the case of the address', () => {
    masterStateMap.set('abc123', { icao24: 'abc123', typecode: 'A21N', registration: 'X-TEST', callsign: 'TST1' });
    expect(liveMetadata('ABC123')).toEqual({ typecode: 'A21N', registration: 'X-TEST', operator: null, callsign: 'TST1', description: null });
});

test('is null when the aircraft is unknown or the feed has no type or registration', () => {
    masterStateMap.set('abc124', { icao24: 'abc124', callsign: 'TST2' });
    for (const id of ['abc124', 'ffffff', '', null, undefined]) expect(liveMetadata(id)).toBeNull();
});

test('only the pollers, which share one request a second, call adsb.fi', () => {
    const root = path.join(__dirname, '..');
    const files = ['server.js', ...['services', 'controllers', 'routes', 'utils', 'middleware', 'db']
        .flatMap(d => fs.readdirSync(path.join(root, d)).filter(f => f.endsWith('.js')).map(f => `${d}/${f}`))];
    const callers = files.filter(f => fs.readFileSync(path.join(root, f), 'utf8').includes('https://opendata.adsb.fi'));
    expect(callers.sort()).toEqual(['services/liveries.js', 'services/pollers.js']);
});
