'use strict';
// Lightweight runtime stats, log-only (no endpoint, no extra upstream traffic):
//   1. outbound request counts per upstream host, by status class — answers
//      "are we over-requesting a source?" (429/403 vs total volume).
//   2. event-loop delay (p50/p99/max) — shows stalls from synchronous SQLite
//      work, WAL checkpoints, ANALYZE etc. on the main thread.
// Every REPORT_MS one `[STATS]` line is written. Disable with RUNTIME_STATS=0.
const { monitorEventLoopDelay } = require('perf_hooks');
const logger = require('../logger');

const REPORT_MS = 5 * 60_000;

let counts = new Map(); // host -> { n, ok, s403, s429, other, err }
const bucket = host => {
    let b = counts.get(host);
    if (!b) { b = { n: 0, ok: 0, s403: 0, s429: 0, other: 0, err: 0 }; counts.set(host, b); }
    return b;
};

function hostOf(input) {
    try {
        const raw = typeof input === 'string' || input instanceof URL ? input : input?.url;
        return new URL(raw).host;
    } catch { return 'unknown'; }
}

// monitorEventLoopDelay samples include the timer resolution itself; subtract
// it so 0 means an idle loop.
const RESOLUTION_MS = 20;
const ms = ns => Math.max(0, Math.round((ns / 1e6 - RESOLUTION_MS) * 10) / 10);

function report(histogram) {
    const parts = [...counts.entries()]
        .sort((a, b) => b[1].n - a[1].n)
        .map(([h, b]) => `${h} n=${b.n} ok=${b.ok} 403=${b.s403} 429=${b.s429} other=${b.other} err=${b.err}`);
    const loop = `eventloop p50=${ms(histogram.percentile(50))}ms p99=${ms(histogram.percentile(99))}ms max=${ms(histogram.max)}ms`;
    logger.info('STATS', `5m window | ${loop} | upstream: ${parts.join(' ; ') || 'none'}`);
    counts = new Map();
    histogram.reset();
}

function install() {
    if (process.env.RUNTIME_STATS === '0' || process.env.JEST_WORKER_ID) return;
    if (globalThis.__runtimeStatsInstalled || typeof globalThis.fetch !== 'function') return;
    globalThis.__runtimeStatsInstalled = true;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async function (input, init) {
        const b = bucket(hostOf(input));
        b.n++;
        try {
            const res = await originalFetch.call(this, input, init);
            if (res.ok) b.ok++;
            else if (res.status === 403) b.s403++;
            else if (res.status === 429) b.s429++;
            else b.other++;
            return res;
        } catch (e) {
            b.err++;
            throw e;
        }
    };

    const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
    histogram.enable();
    setInterval(() => report(histogram), REPORT_MS).unref();
}

module.exports = { install };
