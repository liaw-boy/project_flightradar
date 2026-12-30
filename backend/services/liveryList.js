'use strict';
// The livery list = the reviewed seed (liveries.json, in git) + changes a scheduled
// research job proposed and applyProposal() accepted (livery-changes.json, not in git).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SEED_FILE = path.join(__dirname, '..', 'data', 'liveries.json');
const CHANGES_FILE = process.env.LIVERY_CHANGES_PATH || path.join(__dirname, '..', 'data', 'livery-changes.json');
const REGIONS = ['TW', 'HK', 'JP'];
const MAX_CHANGES = 10;   // per region and run; more than this is a bad answer, not news
const MAX_PLANES = 150;   // one adsb.fi request carries them all
const DAY_MS = 24 * 60 * 60_000;
const CONFIRM_MS = 2 * DAY_MS; // a second run counts only days later, not a rerun
const FORGET_MS = 31 * DAY_MS;

// adsbdb operator code -> name shown, region. An operator missing here is never added automatically.
const AIRLINES = {
    CAL: ['中華航空', 'TW'], EVA: ['長榮航空', 'TW'], SJX: ['星宇航空', 'TW'], TTW: ['台灣虎航', 'TW'], MDA: ['華信航空', 'TW'], UIA: ['立榮航空', 'TW'],
    CPA: ['國泰航空', 'HK'], HKE: ['香港快運', 'HK'], CRK: ['香港航空', 'HK'], HGB: ['大灣區航空', 'HK'], AMU: ['澳門航空', 'HK'],
    ANA: ['全日空', 'JP'], AKX: ['全日空', 'JP'], JAL: ['日本航空', 'JP'], JTA: ['日本越洋航空', 'JP'], SKY: ['天馬航空', 'JP'],
    ADO: ['AIRDO', 'JP'], SNJ: ['空之子航空', 'JP'], SFJ: ['星悅航空', 'JP'], APJ: ['樂桃航空', 'JP'],
    NTH: ['北海道空中系統', 'JP'], IBX: ['IBEX', 'JP'], JAC: ['日本空中通勤', 'JP'], RAC: ['琉球空中通勤', 'JP'], FDA: ['富士夢幻航空', 'JP'],
};
const REG_RE = { TW: /^B-\d{5}$/, HK: /^B-[A-Z]{3}$/, JP: /^JA[0-9A-Z]{4}$/ };
function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
        if (e.code === 'ENOENT') return fallback;
        throw e;
    }
}

const emptyChanges = () => ({ updatedAt: null, added: [], ended: {}, waiting: {} });

function mergeList(seed, changes) {
    const byCode = new Map([...seed, ...changes.added].map(a => [a.icao24, a])); // one row each; a newer livery replaces the seed's
    return [...byCode.values()].slice(0, MAX_PLANES).map(a => (changes.ended[a.reg] ? { ...a, ended: true } : a));
}

function checkShape(proposal) {
    for (const region of REGIONS) {
        const p = proposal?.[region];
        if (!Array.isArray(p?.added) || !Array.isArray(p?.ended)) throw new Error(`${region}: not a proposal`);
        if (p.added.length > MAX_CHANGES || p.ended.length > MAX_CHANGES) throw new Error(`${region}: too many changes`);
    }
}

// "皮卡丘彩繪機" and "皮卡丘噴射機" are one livery; wording varies between runs.
const COMMON_WORDS = new RegExp(`${Object.values(AIRLINES).map(([name]) => name).join('|')}|航空|聯盟|[AB]\\d{3}(neo)?|20\\d\\d|彩繪機?|噴射機?|飛機|特別|塗裝|紀念|[週周]年|聯名|主題|限定|版|號|機|JET`, 'gi');
function sameLivery(a, b) {
    const [x, y] = [a, b].map(s => s.replace(COMMON_WORDS, ' '));
    return a === b || [...x].some((_, i) => /^\S{2}$/.test(x.slice(i, i + 2)) && y.includes(x.slice(i, i + 2)));
}

/**
 * Nothing a model says is taken on its word: a change goes live only when a second run,
 * days later, reports it again, and code, type and airline come from the registry.
 * An aircraft is never removed, only marked: a wrong "ended" must not hide a plane.
 * lookup(reg) -> { icao24, type, operator } | null
 */
async function applyProposal({ seed, changes, proposal, lookup, now = Date.now() }) {
    checkShape(proposal);
    const next = structuredClone(changes);
    for (const [k, w] of Object.entries(next.waiting)) if (now - w.lastAt > FORGET_MS) delete next.waiting[k];
    const report = [];
    const known = new Map(mergeList(seed, next).map(a => [a.reg, a]));
    const hexes = new Set([...known.values()].map(a => a.icao24));

    function confirmed(key, item) {
        const before = next.waiting[key];
        const firstAt = before && sameLivery(before.livery, item.livery) ? before.firstAt : now;
        if (now - firstAt >= CONFIRM_MS) { delete next.waiting[key]; return true; }
        next.waiting[key] = { firstAt, lastAt: now, livery: item.livery, source: item.source };
        return false;
    }

    for (const region of REGIONS) {
        for (const raw of proposal[region].added) {
            const item = clean(raw);
            const say = what => report.push(`${region} + ${item.reg} ${item.livery}: ${what}`);
            const old = known.get(item.reg);
            if (!REG_RE[region].test(item.reg) || !item.livery) { say('rejected, malformed'); continue; }
            if (old && !old.ended) { say('already listed'); continue; }
            const plane = await lookup(item.reg);
            const airline = AIRLINES[plane?.operator];
            if (!plane || !/^[0-9a-f]{6}$/.test(plane.icao24) || !/^[A-Z0-9]{2,4}$/.test(plane.type)) { say('skipped, no transponder code found'); continue; }
            if (airline?.[1] !== region || (old ? old.icao24 !== plane.icao24 : hexes.has(plane.icao24))) { say(`rejected, operator ${plane.operator} or duplicate code`); continue; }
            if (!old && known.size >= MAX_PLANES) { say('rejected, list is full'); continue; }
            if (!confirmed(`+${item.reg}`, item)) { say('waiting for a second report'); continue; }
            const added = { reg: item.reg, icao24: plane.icao24, type: plane.type, airline: airline[0], livery: item.livery, region, source: item.source, addedAt: now };
            next.added = [...next.added.filter(a => a.reg !== added.reg), added];
            delete next.ended[added.reg];
            known.set(added.reg, added);
            hexes.add(added.icao24);
            say(old ? 'NEW LIVERY' : 'ADDED');
        }
        for (const raw of proposal[region].ended) {
            const item = { ...clean(raw), livery: '' };
            const say = what => report.push(`${region} - ${item.reg}: ${what}`);
            const old = known.get(item.reg);
            if (old?.region !== region) { say('rejected, not listed'); continue; }
            if (old.ended || old.addedAt === now) { say('already handled'); continue; }
            if (!confirmed(`-${item.reg}`, item)) { say('waiting for a second report'); continue; }
            next.ended[item.reg] = { source: item.source, at: now };
            known.set(item.reg, { ...old, ended: true });
            say('MARKED as possibly repainted');
        }
    }
    next.updatedAt = now;
    return { changes: next, report };
}

function clean(raw) {
    const text = (v, max) => (typeof v === 'string' ? v.replace(/[\p{C}<>]/gu, '').trim().slice(0, max) : '');
    const source = text(raw?.source, 1000);
    return { reg: text(raw?.reg, 10).toUpperCase(), livery: text(raw?.livery, 30), source: /^https:\/\/\S+$/.test(source) ? source : '' };
}

function writeChanges(changes, file = CHANGES_FILE) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(tmp, JSON.stringify(changes, null, 1), { flag: 'wx', mode: 0o600 });
        fs.renameSync(tmp, file);
    } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
    }
}

const readSeed = () => readJson(SEED_FILE, []);
function readChanges(file = CHANGES_FILE) {
    const c = { ...emptyChanges(), ...readJson(file, {}) };
    if (!Array.isArray(c.added) || typeof c.ended !== 'object' || !c.ended || typeof c.waiting !== 'object' || !c.waiting) throw new Error('livery-changes.json is malformed');
    return c;
}

module.exports = { AIRLINES, CHANGES_FILE, applyProposal, emptyChanges, mergeList, readChanges, readSeed, writeChanges };
