// icao24 -> special livery name. Loaded once, the first time it is needed.
let pending = null;

export function getLiveries() {
    pending ??= fetch('/api/liveries')
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((d) => new Map(d.aircraft.filter((a) => !a.ended).map((a) => [a.icao24, a.livery])))
        .catch(() => { pending = null; return new Map(); });
    return pending;
}
