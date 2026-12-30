'use strict';
// Scheduled livery list update.
//   node scripts/updateLiveries.js list            -> current list, one region per JSON key
//   node scripts/updateLiveries.js apply [--dry]   <- {"TW":{added,ended},"HK":…,"JP":…} on stdin
const { applyProposal, mergeList, readChanges, readSeed, writeChanges } = require('../services/liveryList');

async function lookup(reg) {
    const r = await fetch(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(reg)}`, { headers: { 'User-Agent': 'livery-list/1.0' }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`adsbdb HTTP ${r.status}`); // stop: a failing lookup must not look like "no such aircraft"
    const a = (await r.json())?.response?.aircraft;
    return a?.registration === reg ? { icao24: String(a.mode_s).toLowerCase(), type: String(a.icao_type), operator: a.registered_owner_operator_flag_code } : null;
}

async function main() {
    const [command, flag] = process.argv.slice(2);
    const seed = readSeed();
    const changes = readChanges();
    if (command === 'list') {
        const out = { TW: [], HK: [], JP: [] };
        // names a model supplied stay out of the next prompt
        for (const a of mergeList(seed, changes)) out[a.region].push(`${a.reg} ${a.airline}${a.addedAt ? '' : ` ${a.livery}`}${a.ended ? '（已知換塗裝，不用再報 ended）' : ''}`);
        return console.log(JSON.stringify(out));
    }
    if (command !== 'apply') throw new Error('usage: updateLiveries.js list | apply [--dry]');
    let input = '';
    for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 1_000_000) throw new Error('input too large');
    }
    const result = await applyProposal({ seed, changes, proposal: JSON.parse(input), lookup });
    console.log(result.report.join('\n') || 'no changes');
    if (flag !== '--dry') writeChanges(result.changes);
}

main().then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
