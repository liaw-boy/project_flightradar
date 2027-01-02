'use strict';
// What the live feed already told us about one aircraft. adsb.fi allows one
// request a second for the whole server and the regional poller uses all of it,
// so a page view must never call it: one visitor's click used to cause a 429
// that took the map down for five minutes.
const { masterStateMap } = require('../state/appState');

function liveMetadata(icao24) {
    const p = masterStateMap.get(String(icao24 || '').toLowerCase());
    if (!p || !(p.typecode || p.registration)) return null;
    return {
        typecode: p.typecode || null,
        registration: p.registration || null,
        operator: p.operator || null,
        callsign: p.callsign || null,
        description: p.description || null,
    };
}

module.exports = { liveMetadata };
