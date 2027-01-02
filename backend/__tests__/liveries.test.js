'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const Database = require('better-sqlite3');
const { sourceHealth } = require('../state/appState');
const { createLiveryTracker, buildRotations, predictNext, checkContinuity, readLiveryList } = require('../services/liveries');

const H = 3600_000;
const T0 = 1_800_000_000_000;
const HEX = 'abc123';
const AIRPORTS = {
    VHHH: { icao: 'VHHH', iata: 'HKG', name: 'Hong Kong', country_iso: 'HK', lat: 22.3, lng: 113.9 },
    RCKH: { icao: 'RCKH', iata: 'KHH', name: 'Kaohsiung', country_iso: 'TW', lat: 22.6, lng: 120.3 },
};
const ROUTES = { TST100: ['RCSS', 'RCKH'], TST452: ['VHHH', 'RCKH'], TST431: ['RCKH', 'VHHH'] };

let dir, db, clock, replies, calls, alerts;
let list;
beforeEach(() => {
    list = [{ reg: 'X-TEST', icao24: HEX, type: 'B77W', airline: 'Test', livery: 'Test', region: 'HK' }];
    for (const k of Object.keys(sourceHealth)) delete sourceHealth[k];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livery-'));
    db = new Database(':memory:');
    db.exec('CREATE TABLE flight_sessions (icao24 TEXT, callsign TEXT, start_time INTEGER, end_time INTEGER, updated_at INTEGER)');
    clock = { t: T0 };
    replies = { ac: [], ok: true };
    calls = [];
    alerts = [];
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true }); });

const session = (icao24, callsign, ms) => db.prepare('INSERT INTO flight_sessions VALUES (?,?,?,?,?)')
    .run(icao24, callsign, ms / 1000, ms / 1000 + 3600, ms / 1000 + 3600);

function tracker() {
    return createLiveryTracker({
        db, now: () => clock.t, stateFile: path.join(dir, 'state.json'),
        readList: () => ({ list, listUpdatedAt: null }),
        onInbound: async (a, eta) => { alerts.push({ callsign: a.flight.callsign, eta, saved: savedMark(a.icao24) }); if (a.livery === 'Broken') throw new Error('no'); },
        vrs: { lookupAirport: c => AIRPORTS[c] || null, lookup: c => ROUTES[c] ? { from: ROUTES[c][0], to: ROUTES[c][1] } : null },
        fetchImpl: async url => {
            calls.push(url);
            if (/adsbdb/.test(url)) return /TST777/.test(url)
                ? { ok: true, status: 200, json: async () => ({ response: { flightroute: { origin: { icao_code: 'RCKH' }, destination: { icao_code: 'VHHX' } } } }) }
                : { ok: false, status: 404 };
            return { ok: replies.ok, status: replies.ok ? 200 : 429, json: async () => ({ now: clock.t, ac: replies.ac }) };
        },
    });
}
// What a restart at the moment of sending would find.
function savedMark(icao24) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))[icao24].notified.callsign; } catch { return null; }
}
const heard = (flight, extra = {}) => ({ hex: HEX, flight, lat: 22.4, lon: 116, alt_baro: 30000, seen_pos: 1, ...extra });
async function round(t) { await t.poll({ gapMs: 0 }); await t.finished(); return t.snapshot().aircraft[0]; }

test('rotations: repeated sessions of one flight count once, most common follower wins', () => {
    const rows = [];
    for (let d = 0; d < 4; d++) {
        rows.push({ icao24: 'a', callsign: 'TST1', start: T0 + d * 24 * H }, { icao24: 'a', callsign: 'TST1', start: T0 + d * 24 * H + H },
            { icao24: 'a', callsign: d === 3 ? 'TST9' : 'TST2', start: T0 + d * 24 * H + 3 * H });
    }
    expect(buildRotations(rows).get('TST1')).toEqual({ next: 'TST2', n: 3, share: 0.75, turnMs: 3 * H });
});

test('rotations never link two different aircraft or a gap of days', () => {
    const r = buildRotations([
        { icao24: 'a', callsign: 'TST1', start: T0 }, { icao24: 'b', callsign: 'TST2', start: T0 + H },
        { icao24: 'b', callsign: 'TST3', start: T0 + 72 * H }]);
    expect(r.size).toBe(0);
});

test('prediction: confidence needs 3 consistent turns, and an overdue guess is dropped', () => {
    const rot = new Map([['A', { next: 'B', n: 3, share: 0.6, turnMs: 2 * H }], ['C', { next: 'D', n: 2, share: 1, turnMs: 2 * H }]]);
    const f = { callsign: 'A', startedAt: T0, seenAt: T0 };
    expect(predictNext(rot, f, T0)).toMatchObject({ callsign: 'B', at: T0 + 2 * H, confidence: 'high' });
    expect(predictNext(rot, { ...f, callsign: 'C' }, T0).confidence).toBe('low');
    expect(predictNext(rot, f, T0 + 4 * H + 1)).toBeNull();
    expect(predictNext(rot, null, T0)).toBeNull();
    // A long-haul not yet in the recorded area: flight known, time not.
    expect(predictNext(rot, { ...f, startedAt: null, seenAt: T0 + 9 * H }, T0 + 9 * H)).toMatchObject({ callsign: 'B', at: null });
});

test('a guess that skips legs flown outside the recorded area is dropped or doubted', () => {
    const p = { TPE: { icao: 'RCTP', lat: 25.1, lng: 121.2 }, HKG: { icao: 'VHHH', lat: 22.3, lng: 113.9 }, NRT: { icao: 'RJAA', lat: 35.8, lng: 140.4 } };
    const next = h => ({ callsign: 'B', at: T0, confidence: 'high', turnMs: h * H });
    const out = { dep: p.TPE, arr: p.HKG }, on = { dep: p.HKG, arr: p.NRT };
    expect(checkContinuity(next(6), out, on).confidence).toBe('high');
    expect(checkContinuity(next(20), out, on).confidence).toBe('low'); // room for an unseen round trip
    expect(checkContinuity(next(6), out, { dep: p.NRT, arr: p.TPE })).toBeNull();
    expect(checkContinuity(next(6), out, null).confidence).toBe('low');
    expect(checkContinuity(next(20), { dep: p.HKG, arr: p.NRT }, { dep: p.NRT, arr: p.HKG }).confidence).toBe('high'); // overnight inside the area
});

test('flying to Taiwan is seen outside the map coverage, with the next flight estimated', async () => {
    for (let d = 1; d <= 3; d++) { session('ffffff', 'TST452', T0 - d * 24 * H); session('ffffff', 'TST431', T0 - d * 24 * H + 2 * H); }
    replies.ac = [heard('TST452 ')];
    const a = await round(tracker());
    expect(a).toMatchObject({ status: 'flying', toTaiwan: 'now', position: { lat: 22.4, lng: 116 } });
    expect(a.flight).toMatchObject({ callsign: 'TST452', dep: { iata: 'HKG' }, arr: { iata: 'KHH' } });
    expect(a.next).toMatchObject({ callsign: 'TST431', confidence: 'high', arr: { iata: 'HKG' } });
});

test('a domestic hop is not "to Taiwan"', async () => {
    replies.ac = [heard('TST100')];
    expect((await round(tracker())).toTaiwan).toBeNull();
});

test('leaving Taiwan is not "to Taiwan"; a lost signal is "silent" and keeps the last flight', async () => {
    replies.ac = [heard('TST431')];
    const t = tracker();
    expect((await round(t)).toTaiwan).toBeNull();
    clock.t += 2 * H; // long enough to have landed
    replies.ac = [];
    expect(await round(t)).toMatchObject({ status: 'silent', position: null, toTaiwan: null, flight: { callsign: 'TST431', seenAt: T0 } });
});

test('lost over the sea on the way to Taiwan stays inbound only until it should have landed', async () => {
    replies.ac = [heard('TST452')]; // ~440 km out: 33 min + 20 min margin
    const t = tracker();
    await round(t);
    replies.ac = [];
    clock.t += 30 * 60_000;
    expect(await round(t)).toMatchObject({ status: 'silent', toTaiwan: 'now' });
    clock.t += 30 * 60_000;
    expect((await round(t)).toTaiwan).toBeNull();
});

test('no answer from the feed is "unknown", not "silent"', async () => {
    const t = tracker();
    expect(t.snapshot()).toMatchObject({ stale: true, aircraft: [{ status: 'unknown' }] });
    clock.t += 60_000;
    await round(t);
    expect(t.snapshot()).toMatchObject({ stale: false, aircraft: [{ status: 'silent' }] });
    replies.ok = false;
    clock.t += 6 * 60_000;
    expect((await round(t)).status).toBe('unknown');
});

test('airborne without a usable callsign never borrows an old flight', async () => {
    session(HEX, 'TST452', T0 - 72 * H);
    replies.ac = [heard('')];
    const t = tracker();
    expect(await round(t)).toMatchObject({ status: 'flying', flight: null, toTaiwan: null });
    clock.t += 60_000; replies.ac = [heard('TST452')]; await round(t);
    clock.t += 60_000; replies.ac = [heard('@@@@@@@@')];
    expect((await round(t)).flight).toBeNull();
});

test('the next flight is timed from entering the recorded area, not from a departure far away', async () => {
    for (let d = 1; d <= 3; d++) { session('ffffff', 'TST452', T0 - d * 24 * H); session('ffffff', 'TST431', T0 - d * 24 * H + 2 * H); }
    replies.ac = [heard('TST452')];
    const t = tracker();
    expect((await round(t)).next).toMatchObject({ callsign: 'TST431', at: null });
    clock.t += 11 * H;
    await round(t);
    db.prepare('INSERT INTO flight_sessions VALUES (?,?,?,NULL,?)').run(HEX, 'TST452', clock.t / 1000, clock.t / 1000);
    clock.t += 60_000;
    expect((await round(t)).next).toMatchObject({ callsign: 'TST431', at: T0 + 13 * H });
});

test('an arrival whose next flight comes to Taiwan is marked "next"', async () => {
    for (let d = 1; d <= 3; d++) { session('ffffff', 'TST431', T0 - d * 24 * H); session('ffffff', 'TST452', T0 - d * 24 * H + 3 * H); }
    replies.ac = [heard('TST431')];
    expect((await round(tracker())).toTaiwan).toBe('next');
});

test('at the gate without an altitude is on the ground; malformed records are skipped', async () => {
    replies.ac = [{ hex: 5 }, { hex: HEX, flight: 7 }, heard('TST452', { alt_baro: undefined, gs: 0 })];
    expect(await round(tracker())).toMatchObject({ status: 'ground', toTaiwan: 'next' });
});

test('long parking under one callsign does not move the estimate', async () => {
    for (let d = 1; d <= 3; d++) { session('ffffff', 'TST452', T0 - d * 24 * H); session('ffffff', 'TST431', T0 - d * 24 * H + 5 * H); }
    for (let i = 0; i < 12; i++) session(HEX, 'TST452', T0 - 4 * H + i * H / 4);
    replies.ac = [heard('TST452', { alt_baro: 'ground' })];
    expect((await round(tracker())).next.at).toBe(T0 + H);
});

test('on the ground without a callsign still shows the recorded last flight', async () => {
    session(HEX, 'TST431', T0 - 3 * H);
    replies.ac = [heard('', { alt_baro: 'ground' })];
    expect(await round(tracker())).toMatchObject({ status: 'ground', flight: { callsign: 'TST431' } });
});

test('boarding abroad for Taiwan counts as "next"; landed in Taiwan does not', async () => {
    replies.ac = [heard('TST452', { alt_baro: 'ground', lat: 22.3, lon: 113.9 })];
    expect((await round(tracker())).toTaiwan).toBe('next');
    fs.rmSync(path.join(dir, 'state.json'), { force: true });
    replies.ac = [heard('TST452', { alt_baro: 'ground', lat: 22.6, lon: 120.3 })];
    expect((await round(tracker())).toTaiwan).toBeNull();
});

test('fading reception: a record without altitude, speed or position does not end the approach', async () => {
    replies.ac = [heard('TST452')];
    const t = tracker();
    await round(t);
    clock.t += 6 * 60_000;
    replies.ac = [{ hex: HEX, flight: 'TST452' }];
    expect(await round(t)).toMatchObject({ status: 'flying', toTaiwan: 'now', position: null });
    clock.t += 10 * 60_000;
    replies.ac = [];
    expect(await round(t)).toMatchObject({ status: 'silent', toTaiwan: 'now', position: { lat: 22.4 } });
});

test('landed out of sight: bare or position-less records do not keep it inbound or boarding', async () => {
    replies.ac = [heard('TST452', { lat: 21, lon: 114.5 })];
    const t = tracker();
    await round(t);
    clock.t += 3 * H;
    replies.ac = [{ hex: HEX, flight: 'TST452' }];
    expect((await round(t)).toTaiwan).toBeNull();
    clock.t += 60_000; // past the shared snapshot
    replies.ac = [{ hex: HEX, flight: 'TST452', alt_baro: 'ground' }];
    expect(await round(t)).toMatchObject({ status: 'ground', toTaiwan: null });
});

test('at the gate without a callsign keeps the time the old flight was really heard', async () => {
    session(HEX, 'TST431', T0 - 72 * H);
    replies.ac = [heard('', { alt_baro: 'ground' })];
    expect((await round(tracker())).flight.seenAt).toBeLessThan(T0 - 70 * H);
});

test('a bare record for a different flight does not inherit "airborne"', async () => {
    replies.ac = [heard('TST452')];
    const t = tracker();
    await round(t);
    clock.t += H;
    replies.ac = [{ hex: HEX, flight: 'TST999' }];
    expect((await round(t)).status).toBe('ground');
});

test('never asks when the map feed is backing off or its round ran long', async () => {
    const t = tracker();
    await t.poll({ gapMs: 0, roundMs: 10_000 });
    sourceHealth['adsb.fi-v3'] = { cbUntil: Date.now() + 60_000 };
    await t.poll({ gapMs: 0 });
    expect(calls).toHaveLength(0);
});

test('callsign dropping out mid-flight keeps the flight; state survives a restart', async () => {
    replies.ac = [heard('TST452')];
    const t = tracker();
    await round(t);
    clock.t += 60_000;
    replies.ac = [heard('')];
    expect((await round(t)).flight.callsign).toBe('TST452');
    expect(tracker().snapshot().aircraft[0].flight).toMatchObject({ callsign: 'TST452', seenAt: T0 + 60_000 });
});

test('a newer recorded session wins over an older live sighting', async () => {
    replies.ac = [heard('TST452')];
    const t = tracker();
    await round(t);
    clock.t += 5 * H;
    session(HEX, 'TST431', T0 + 4 * H);
    expect(t.snapshot().aircraft[0].flight.callsign).toBe('TST431');
});

test('only a flight missing from the local route table is asked upstream, once', async () => {
    replies.ac = [heard('TST777')];
    const t = tracker();
    expect((await round(t)).flight).toMatchObject({ dep: { iata: 'KHH' }, arr: { iata: 'HKG' } });
    clock.t += 60_000; replies.ac = [heard('TST888')]; await round(t);
    clock.t += 60_000; await round(t);
    expect(calls.filter(u => /adsbdb/.test(u))).toHaveLength(2); // the 404 is remembered
});

test('inbound alert: once per flight, through a blank callsign, a restart and more than 12 hours', async () => {
    replies.ac = [heard('TST452')];
    let t = tracker();
    await round(t);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].saved).toBe('TST452');
    expect((alerts[0].eta - T0) / 60_000).toBeCloseTo(66, 0); // 443 km at 800 km/h, and as long again (at most 35 min)
    clock.t += 5 * 60_000;
    replies.ac = [heard('')];
    expect((await round(t)).toTaiwan).toBe('now');
    for (let i = 1; i <= 15; i++) {
        clock.t += H;
        replies.ac = [heard(i % 5 === 0 ? '' : 'TST452')];
        if (i === 7) t = tracker();
        await round(t);
    }
    expect(alerts).toHaveLength(1);
});

test('inbound alert: the same flight number on a later day is announced again', async () => {
    replies.ac = [heard('TST452')];
    const t = tracker();
    await round(t);
    clock.t += 24 * H;
    await round(t);
    expect(alerts).toHaveLength(2);
});

test('inbound alert: a route found late still counts; domestic, outbound and "next" do not', async () => {
    replies.ac = [heard('TST888')];
    const t = tracker();
    await round(t);
    expect(alerts).toHaveLength(0);
    ROUTES.TST888 = ['VHHH', 'RCKH'];
    clock.t += 60_000;
    await round(t);
    delete ROUTES.TST888;
    expect(alerts.map(a => a.callsign)).toEqual(['TST888']);
    for (const ac of [heard('TST100'), heard('TST431'), heard('TST452', { lat: 22.3, lon: 113.9, alt_baro: 'ground' })]) {
        clock.t += 60_000;
        replies.ac = [ac];
        await round(t);
    }
    expect(alerts).toHaveLength(1);
});

test('inbound alert: one that fails neither stops the others nor escapes', async () => {
    const escaped = jest.fn();
    process.on('unhandledRejection', escaped);
    list = [{ ...list[0], livery: 'Broken' }, { ...list[0], reg: 'X-TWO', icao24: 'abc124' }];
    replies.ac = [heard('TST452'), heard('TST452', { hex: 'abc124' })];
    await round(tracker());
    process.off('unhandledRejection', escaped);
    expect(alerts).toHaveLength(2);
    expect(escaped).not.toHaveBeenCalled();
});

test('inbound alert: a feed flipping between two flights cannot flood the channel', async () => {
    ROUTES.TST453 = ['VHHH', 'RCKH'];
    const t = tracker();
    const rounds = [];
    for (let i = 0; i < 90; i++) {
        replies.ac = [heard(i % 2 ? 'TST453' : 'TST452')];
        await t.poll({ gapMs: 0 });
        rounds.push(t.finished());
        await new Promise(r => setImmediate(r));
        clock.t += 60_000;
    }
    await Promise.all(rounds);
    delete ROUTES.TST453;
    expect(alerts).toHaveLength(1);
});

test('one request a minute; a refusal opens the breaker instead of retrying', async () => {
    const t = tracker();
    await round(t); await round(t);
    expect(calls.filter(u => /adsb\.fi/.test(u))).toHaveLength(1);
    replies.ok = false;
    clock.t += 60_000; await round(t);
    clock.t += 60_000; await round(t);
    expect(calls.filter(u => /adsb\.fi/.test(u))).toHaveLength(2);
});

test('a changed list is picked up without a restart; an unreadable one keeps the old', async () => {
    const t = tracker();
    list = [...list, { ...list[0], reg: 'X-NEW', icao24: 'abcdef' }];
    clock.t += 11 * 60_000;
    t.poll({ gapMs: 0 });
    expect(t.snapshot().aircraft).toHaveLength(2);
    list = null;
    clock.t += 11 * 60_000;
    await t.poll({ gapMs: 0 });
    expect(t.snapshot().aircraft).toHaveLength(2);
    await t.finished();
});

test('a broken changes file at startup falls back to the reviewed list', () => {
    const broken = () => { throw new Error('bad'); };
    expect(readLiveryList(true, broken).list.length).toBeGreaterThan(50);
    expect(readLiveryList(true, () => ({ added: [null], ended: {}, waiting: {} })).list.length).toBeGreaterThan(50);
    expect(() => readLiveryList(false, broken)).toThrow('bad');
});

test('list: unique, well-formed aircraft', () => {
    const list = require('../data/liveries.json');
    expect(new Set(list.map(a => a.icao24)).size).toBe(list.length);
    for (const a of list) {
        expect(a.icao24).toMatch(/^[0-9a-f]{6}$/);
        expect(['TW', 'HK', 'JP']).toContain(a.region);
        expect(a.reg && a.type && a.airline && a.livery).toBeTruthy();
    }
});

test('page script parses', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'public', 'page-liveries.html'), 'utf8');
    expect(() => new vm.Script(html.match(/<script>([\s\S]*)<\/script>/)[1])).not.toThrow();
});
