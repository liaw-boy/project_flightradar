'use strict';
// Server-side memory for /api/photos/:icao24. Without it every visitor's every
// photo goes to Planespotters from this one IP, and a list page asks for dozens.
// Also merges identical requests in flight. "No photo" is remembered too, for less long.
const HEX_RE = /^~?[0-9a-f]{6}$/i;

function createPhotoCache({ ttlMs = 60 * 60_000, emptyTtlMs = 10 * 60_000, max = 2000, now = () => Date.now() } = {}) {
    const entries = new Map(); // key -> { body, until }, oldest first
    const waiting = new Map(); // key -> responses waiting for the first one

    return function photoCache(req, res, next) {
        if (!HEX_RE.test(req.params.icao24)) return res.status(400).json({ error: 'Invalid icao24' });
        const key = `${req.params.icao24.toLowerCase()}|${req.query.reg || ''}`;
        const send = (r, status, body) => {
            if (status === 200) r.set('Cache-Control', 'public, max-age=3600');
            r.status(status).json(body);
        };

        const hit = entries.get(key);
        if (hit && now() < hit.until) return send(res, 200, hit.body);
        if (waiting.has(key)) { waiting.get(key).push(res); return; }
        waiting.set(key, []);

        const json = res.json.bind(res);
        res.json = body => {
            const others = waiting.get(key) || [];
            waiting.delete(key);
            if (res.statusCode === 200) {
                entries.delete(key);
                entries.set(key, { body, until: now() + (body?.length ? ttlMs : emptyTtlMs) });
                if (entries.size > max) entries.delete(entries.keys().next().value);
            }
            for (const r of others) send(r, res.statusCode, body);
            return json(body);
        };
        next();
    };
}

module.exports = { createPhotoCache };
