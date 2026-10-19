'use strict';
// [2026-10-08] Slow-query log for the main better-sqlite3 handle.
// better-sqlite3 is synchronous, so every slow statement blocks the whole
// event loop (runtimeStats measured 1-44 s stalls every 5 min). This wraps
// prepare()/exec()/pragma()/transaction() and logs anything slower than
// SLOW_MS with its SQL, throttled per statement so a slow loop can't flood
// the log. Measurement only — results and errors pass through unchanged.
// Disable with SLOW_QUERY_LOG=0.
const SLOW_MS = Number(process.env.SLOW_QUERY_MS) || 200;
const LOG_EVERY_MS = 60_000;

const _seen = new Map(); // key -> { lastLogAt, suppressed, suppressedMaxMs }

function report(kind, sql, ms) {
    const key = `${kind}:${sql}`;
    const now = Date.now();
    let s = _seen.get(key);
    if (!s) { s = { lastLogAt: 0, suppressed: 0, suppressedMaxMs: 0 }; _seen.set(key, s); }
    if (now - s.lastLogAt < LOG_EVERY_MS) {
        s.suppressed++;
        s.suppressedMaxMs = Math.max(s.suppressedMaxMs, ms);
        return;
    }
    const extra = s.suppressed ? ` (+${s.suppressed} more since last log, max ${Math.round(s.suppressedMaxMs)}ms)` : '';
    console.warn(`[SQLite] SLOW ${kind} ${Math.round(ms)}ms${extra}: ${sql.replace(/\s+/g, ' ').trim().slice(0, 160)}`);
    s.lastLogAt = now;
    s.suppressed = 0;
    s.suppressedMaxMs = 0;
}

function timed(kind, sql, fn, self, args) {
    const t0 = performance.now();
    try {
        return fn.apply(self, args);
    } finally {
        const ms = performance.now() - t0;
        if (ms >= SLOW_MS) report(kind, sql, ms);
    }
}

function instrument(db) {
    if (process.env.SLOW_QUERY_LOG === '0') return db;

    const origPrepare = db.prepare;
    db.prepare = function (sql, ...rest) {
        const stmt = origPrepare.call(this, sql, ...rest);
        for (const m of ['run', 'get', 'all']) {
            const orig = stmt[m];
            stmt[m] = function (...args) { return timed(m, sql, orig, this, args); };
        }
        return stmt;
    };

    const origExec = db.exec;
    db.exec = function (sql) { return timed('exec', sql, origExec, this, [sql]); };

    const origPragma = db.pragma;
    db.pragma = function (src, ...rest) { return timed('pragma', src, origPragma, this, [src, ...rest]); };

    const origTransaction = db.transaction;
    db.transaction = function (fn) {
        const tx = origTransaction.call(this, fn);
        const label = `transaction(${fn.name || 'anonymous'})`;
        const wrap = variant => function (...args) { return timed('tx', label, variant, this, args); };
        const wrapped = wrap(tx);
        for (const v of ['deferred', 'immediate', 'exclusive']) {
            if (typeof tx[v] === 'function') wrapped[v] = wrap(tx[v]);
        }
        wrapped.default = wrapped;
        return wrapped;
    };

    return db;
}

module.exports = { instrument };
