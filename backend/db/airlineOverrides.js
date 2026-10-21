'use strict';
// Applies data/airline_overrides.json on top of the generated airline table
// (data/processed/airlines.json), which is stale for this region.

const ICAO_RE = /^[A-Z]{3}$/; // also rejects __proto__, constructor and _comment

function applyAirlineOverrides(table, overrides) {
    let applied = 0;
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return applied;
    for (const [icao, v] of Object.entries(overrides)) {
        if (!ICAO_RE.test(icao) || !v || typeof v.name !== 'string') continue;
        table[icao] = { iata: typeof v.iata === 'string' ? v.iata : null, name: v.name };
        applied++;
    }
    return applied;
}

// Never throws: a missing or malformed file must not stop the other data loads.
function loadAirlineOverrides(file, table, fs = require('fs')) {
    if (!fs.existsSync(file)) return { applied: 0, error: null };
    try {
        return { applied: applyAirlineOverrides(table, JSON.parse(fs.readFileSync(file, 'utf8'))), error: null };
    } catch (e) {
        return { applied: 0, error: e.message };
    }
}

module.exports = { applyAirlineOverrides, loadAirlineOverrides };
