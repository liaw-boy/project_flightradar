'use strict';
/**
 * SQLite initializer — replaces MongoDB for TrackPoint + FlightSession.
 * Uses WAL mode for concurrent reads + better write throughput.
 */
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_DIR  = path.join(__dirname, '..', 'data');
// DB_PATH override lets a scratch instance run against its own file instead
// of writing to the same aerostrat.db as the live systemd service — two
// separate processes sharing one WAL-mode SQLite file caused the "database
// disk image is malformed" corruption seen recurring on the hourly prune.
const DB_PATH = process.env.AEROSTRAT_DB_PATH || path.join(DB_DIR, 'aerostrat.db');

if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });

const db = new Database(DB_PATH);
require('./slowQueryLog').instrument(db); // [2026-10-08] log statements slower than 200ms

// WAL mode: concurrent reads don't block writes
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
// [2026-10-08] 32MB -> 256MB: with a 15GB DB the tiny cache made every INSERT/DELETE a
// cold-page disk read (slow-query log: 5000-row prune DELETEs took ~3s, ingest transactions up to 12s).
db.pragma('cache_size = -262144');  // 256MB page cache
db.pragma('temp_store = MEMORY');

// ── Flight Sessions ────────────────────────────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS flight_sessions (
    session_id       TEXT PRIMARY KEY,
    icao24           TEXT NOT NULL,
    callsign         TEXT,
    status           TEXT DEFAULT 'ACTIVE',
    start_time       INTEGER,
    end_time         INTEGER,
    departure_airport TEXT,
    arrival_airport  TEXT,
    created_at       INTEGER DEFAULT (unixepoch()),
    updated_at       INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_fs_status  ON flight_sessions(status);
CREATE INDEX IF NOT EXISTS idx_fs_icao24  ON flight_sessions(icao24);
CREATE INDEX IF NOT EXISTS idx_fs_callsign ON flight_sessions(callsign);
`);

// ── Track Points (append-only time-series) ────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS track_points (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id    TEXT    NOT NULL,
    icao24        TEXT    NOT NULL,
    ts            INTEGER NOT NULL,
    lat           REAL,
    lng           REAL,
    altitude      REAL,
    velocity      REAL,
    heading       REAL,
    vertical_rate REAL,
    on_ground     INTEGER DEFAULT 0,
    squawk        TEXT,
    callsign      TEXT
);
CREATE INDEX IF NOT EXISTS idx_tp_session ON track_points(session_id, ts);
CREATE INDEX IF NOT EXISTS idx_tp_icao24  ON track_points(icao24);
CREATE INDEX IF NOT EXISTS idx_tp_ts      ON track_points(ts);
`);

// ── Trajectory Predictor: predicted-vs-actual log ─────────────────────────
// One row per completed prediction: what the model guessed 2s ago for this
// aircraft, and what the next real position update actually turned out to
// be. This is the feedback loop retrain_and_promote.py needs to learn from
// its own real-world misses, not just replay historical track_points.
db.exec(`
CREATE TABLE IF NOT EXISTS prediction_log (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    icao24            TEXT    NOT NULL,
    ts                INTEGER NOT NULL,
    predicted_lat     REAL,
    predicted_lng     REAL,
    predicted_altitude REAL,
    actual_lat        REAL,
    actual_lng        REAL,
    actual_altitude   REAL,
    error_km          REAL,
    created_at        INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_pl_icao24 ON prediction_log(icao24, ts);
CREATE INDEX IF NOT EXISTS idx_pl_ts     ON prediction_log(ts);
CREATE INDEX IF NOT EXISTS idx_pl_error  ON prediction_log(error_km);
`);
// steps_ahead: how many RESAMPLE_DT_S-sized rollout steps this prediction
// extrapolated (see ml_trajectory/dataset.py) — needed to segment accuracy
// by prediction horizon (5s vs 90s predictions have very different error
// distributions). Added 2026-08-31, after prediction_log already existed —
// same guarded-ALTER pattern as the users table migration above.
{
    const plCols = db.pragma('table_info(prediction_log)').map(c => c.name);
    if (!plCols.includes('steps_ahead')) {
        db.exec('ALTER TABLE prediction_log ADD COLUMN steps_ahead INTEGER');
    }
}

// ── Mictronics Aircraft Registry (static, weekly sync) ───────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS mictronics_aircraft (
    icao24       TEXT PRIMARY KEY,
    registration TEXT,
    typecode     TEXT,
    operator     TEXT,
    model        TEXT,
    synced_at    INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_mic_typecode ON mictronics_aircraft(typecode);
`);

// ── User Accounts ─────────────────────────────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT UNIQUE NOT NULL,
    email         TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    avatar_color  TEXT DEFAULT '#4CAF50',
    created_at    INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
`);

// ── User Personal Flight Records ───────────────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS user_flights (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    flight_date   TEXT NOT NULL,
    flight_number TEXT,
    callsign      TEXT,
    icao24        TEXT,
    aircraft_type TEXT,
    registration  TEXT,
    dep_icao      TEXT,
    arr_icao      TEXT,
    dep_time      TEXT,
    arr_time      TEXT,
    seat_number   TEXT,
    seat_class    TEXT CHECK(seat_class IN ('economy','business','first','premium_economy')),
    notes         TEXT,
    created_at    INTEGER DEFAULT (unixepoch()),
    updated_at    INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_uf_user_id   ON user_flights(user_id);
CREATE INDEX IF NOT EXISTS idx_uf_date      ON user_flights(flight_date);
`);

// ── Monitor Sessions (persistent across restarts) ─────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS monitor_sessions (
    token      TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
);
`);

// ── Migrations ─────────────────────────────────────────────────────────────
// Add columns that may not exist in older DB instances.
const existingCols = db.pragma('table_info(users)').map(c => c.name);
if (!existingCols.includes('is_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
}
if (!existingCols.includes('is_superadmin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_superadmin INTEGER NOT NULL DEFAULT 0');
}
// liawboy is the permanent super-admin; ensure flag is set even after schema changes.
db.prepare("UPDATE users SET is_superadmin = 1, is_admin = 1 WHERE username = 'liawboy'").run();

// ── Batched TTL cleanup (24 h) — non-blocking, yields between chunks ─────
const PRUNE_BATCH = 5000;            // ~120ms DELETE blocks — short enough for healthy event loop
const PRUNE_PAUSE_MS = 500;          // 500ms pause — ample time for HTTP I/O between batches
// [2026-10-08] The slow-query log measured 5000-row track_points DELETEs at 1-3.3s each (the
// "~120ms" above no longer holds on a 40M-row table), freezing the event loop for seconds at a
// time. Smaller batches keep each freeze short; ~900k rows/h expire, so 1000 rows per ~1s still
// outpaces the ~250 rows/s ingest. Tunable via env without a code change.
const TRACK_PRUNE_BATCH = Number(process.env.TRACK_PRUNE_BATCH) || 1000;
const TRACK_PRUNE_PAUSE_MS = Number(process.env.TRACK_PRUNE_PAUSE_MS) || 250;
let _trackPruneRunning = false; // hourly timer must not start a second chain on top of a long one
const _pruneStmt = db.prepare(
    'DELETE FROM track_points WHERE rowid IN (SELECT rowid FROM track_points WHERE ts < ? LIMIT ?)'
);

function pruneOldTrackPoints() {
    if (_trackPruneRunning) return;
    _trackPruneRunning = true;
    const cutoff = Math.floor(Date.now() / 1000) - 24 * 3600;
    let totalDeleted = 0;

    function batch() {
        try {
            const info = _pruneStmt.run(cutoff, TRACK_PRUNE_BATCH);
            totalDeleted += info.changes;
            if (info.changes >= TRACK_PRUNE_BATCH) {
                if (totalDeleted % 500000 === 0) {
                    console.log(`[SQLite] Prune progress: ${totalDeleted} rows deleted so far…`);
                }
                setTimeout(batch, TRACK_PRUNE_PAUSE_MS);
                return;
            }
            if (totalDeleted > 0) {
                console.log(`[SQLite] Pruned ${totalDeleted} track points older than 24h`);
            }
            db.pragma('wal_checkpoint(PASSIVE)');
        } catch (e) {
            console.error('[SQLite] Prune batch error:', e.message);
        }
        _trackPruneRunning = false;
    }
    batch();
}

// ── Session retention ──────────────────────────────────────────────────────
// flight_sessions had no cleanup at all and had grown to ~12M rows (≈2GB with
// its indexes) against 6 registered users. Track points only live 24h, so a
// session far older than that has no trajectory left to show — it is dead
// weight. user_flights (the user-authored flight log) has no foreign key into
// this table, so pruning here never touches user data.
//
// Rows are stored in insertion order, so the oldest sit at the front of the
// table and each batch finds its 5000 victims within a few ms — no index on
// created_at required, which avoids a multi-second blocking index build.
const SESSION_RETENTION_DAYS = Number(process.env.SESSION_RETENTION_DAYS) || 7;
const _pruneSessionStmt = db.prepare(
    'DELETE FROM flight_sessions WHERE rowid IN (SELECT rowid FROM flight_sessions WHERE created_at < ? LIMIT ?)'
);

function pruneOldSessions() {
    const cutoff = Math.floor(Date.now() / 1000) - SESSION_RETENTION_DAYS * 86400;
    let totalDeleted = 0;

    function batch() {
        try {
            const info = _pruneSessionStmt.run(cutoff, PRUNE_BATCH);
            totalDeleted += info.changes;
            if (info.changes >= PRUNE_BATCH) {
                if (totalDeleted % 500000 === 0) {
                    console.log(`[SQLite] Session prune progress: ${totalDeleted} rows deleted so far…`);
                }
                setTimeout(batch, PRUNE_PAUSE_MS);
            } else {
                if (totalDeleted > 0) {
                    console.log(`[SQLite] Pruned ${totalDeleted} flight sessions older than ${SESSION_RETENTION_DAYS}d`);
                }
                db.pragma('wal_checkpoint(PASSIVE)');
            }
        } catch (e) {
            console.error('[SQLite] Session prune batch error:', e.message);
        }
    }
    batch();
}

// ── prediction_log retention ───────────────────────────────────────────────
// Had no cleanup at all: 246M rows by 2026-09-23, growing ~17.6M/day, and
// retrain_and_promote.py's load_hard_icao24s() GROUP BY over the whole table
// was a leading cause of the nightly retrain hitting its 30-min timeout 11
// nights running. That query only wants icao24s the *current* model misses
// on, so recent rows are all it should ever see anyway.
const PREDICTION_LOG_RETENTION_DAYS = Number(process.env.PREDICTION_LOG_RETENTION_DAYS) || 3;
const _prunePredictionLogStmt = db.prepare(
    'DELETE FROM prediction_log WHERE rowid IN (SELECT rowid FROM prediction_log WHERE ts < ? LIMIT ?)'
);
// Much smaller batch than PRUNE_BATCH: with three secondary indexes and a
// 246M-row table, a 5000-row DELETE here measured up to ~900ms of blocked
// event loop (local pings went from ~1ms to 900ms, adsb.lol fetches started
// timing out). 500 rows keeps each block short.
const PREDICTION_LOG_PRUNE_BATCH = 500;
// A backlog run can outlast the hourly interval (the initial ~190M-row
// backlog takes more than a day at this rate) — don't start a second chain on top.
let _predictionLogPruneRunning = false;

function prunePredictionLog() {
    if (_predictionLogPruneRunning) return;
    _predictionLogPruneRunning = true;
    const cutoff = Math.floor(Date.now() / 1000) - PREDICTION_LOG_RETENTION_DAYS * 86400;
    let totalDeleted = 0;

    function batch() {
        try {
            const info = _prunePredictionLogStmt.run(cutoff, PREDICTION_LOG_PRUNE_BATCH);
            totalDeleted += info.changes;
            if (info.changes >= PREDICTION_LOG_PRUNE_BATCH) {
                if (totalDeleted % 500000 === 0) {
                    console.log(`[SQLite] prediction_log prune progress: ${totalDeleted} rows deleted so far…`);
                }
                setTimeout(batch, PRUNE_PAUSE_MS);
                return;
            }
            if (totalDeleted > 0) {
                console.log(`[SQLite] Pruned ${totalDeleted} prediction_log rows older than ${PREDICTION_LOG_RETENTION_DAYS}d`);
            }
            db.pragma('wal_checkpoint(PASSIVE)');
        } catch (e) {
            console.error('[SQLite] prediction_log prune batch error:', e.message);
        }
        _predictionLogPruneRunning = false;
    }
    batch();
}

// ── Periodic WAL checkpoint — every 5 minutes (PASSIVE: non-blocking) ───────
// If WAL exceeds 2GB, escalate to TRUNCATE to prevent unbounded growth.
const WAL_SIZE_LIMIT_BYTES = 512 * 1024 * 1024; // 512MB — TRUNCATE to reclaim disk space
function walCheckpoint() {
    try {
        const { statSync } = require('fs');
        const walPath = db.name + '-wal';
        let walSize = 0;
        try { walSize = statSync(walPath).size; } catch { /* file may not exist */ }

        if (walSize > WAL_SIZE_LIMIT_BYTES) {
            const sizeMB = Math.round(walSize / 1024 / 1024);
            console.warn(`[SQLite] WAL ${sizeMB}MB exceeds 512MB limit — running TRUNCATE`);
            const result = db.pragma('wal_checkpoint(TRUNCATE)');
            const r = result[0];
            let sizeAfter = 0;
            try { sizeAfter = Math.round(statSync(walPath).size / 1024 / 1024); } catch { /* truncated away */ }
            console.log(`[SQLite] WAL TRUNCATE (size trigger): busy=${r?.busy} log=${r?.log} checkpointed=${r?.checkpointed} | ${sizeMB}MB → ${sizeAfter}MB`);
        } else {
            const result = db.pragma('wal_checkpoint(PASSIVE)');
            const r = result[0];
            if (r && r.log > 0) {
                console.log(`[SQLite] WAL checkpoint: ${r.busy} busy, ${r.log} log pages, ${r.checkpointed} checkpointed`);
            }
        }
    } catch (e) {
        console.error('[SQLite] WAL checkpoint error:', e.message);
    }
}

// ── Weekly WAL TRUNCATE — Sunday 03:00, shrinks the physical WAL file ────────
// PASSIVE flushes pages but never truncates the file; TRUNCATE actually reclaims disk.
function walTruncate() {
    try {
        const walPath = db.name + '-wal';
        const { statSync } = require('fs');
        const sizeBefore = (() => { try { return Math.round(statSync(walPath).size / 1024 / 1024); } catch { return 0; } })();
        const result = db.pragma('wal_checkpoint(TRUNCATE)');
        const r = result[0];
        const sizeAfter = (() => { try { return Math.round(statSync(walPath).size / 1024 / 1024); } catch { return 0; } })();
        console.log(`[SQLite] WAL TRUNCATE: busy=${r?.busy} log=${r?.log} checkpointed=${r?.checkpointed} | WAL ${sizeBefore}MB → ${sizeAfter}MB`);
    } catch (e) {
        console.error('[SQLite] WAL TRUNCATE error:', e.message);
    }
}

// ── ANALYZE — update query planner statistics (every 6 hours) ───────────────
// Keeps SQLite's query planner accurate after large inserts/deletes.
// Much cheaper than VACUUM — no page rewrite, typically <100ms.
function analyzeDb() {
    try {
        db.exec('ANALYZE');
        console.log('[SQLite] ANALYZE complete');
    } catch (e) {
        console.error('[SQLite] ANALYZE error:', e.message);
    }
}

// ── VACUUM — reclaim freed pages (weekly, Sunday 04:00 local) ───────────────
// Only runs if DB has grown significantly fragmented (freelist_count > 10k pages).
// WAL mode: VACUUM rewrites the entire DB — schedule during low-traffic window.
function vacuumIfNeeded() {
    try {
        const freelistCount = db.pragma('freelist_count', { simple: true });
        if (freelistCount > 10000) {
            console.log(`[SQLite] VACUUM starting — ${freelistCount} free pages`);
            db.exec('VACUUM');
            console.log('[SQLite] VACUUM complete');
        }
    } catch (e) {
        console.error('[SQLite] VACUUM error:', e.message);
    }
}

// Defer startup prune 5s so server starts listening first
setTimeout(pruneOldTrackPoints, 5000);
setInterval(pruneOldTrackPoints, 3600 * 1000);
// Offset from the track-point pruner so the two don't contend on startup.
setTimeout(pruneOldSessions, 30_000);
setInterval(pruneOldSessions, 3600 * 1000);
setTimeout(prunePredictionLog, 60_000);
setInterval(prunePredictionLog, 3600 * 1000);
setInterval(walCheckpoint, 5 * 60 * 1000);
setInterval(analyzeDb, 6 * 3600 * 1000);

// Weekly maintenance window — Sunday 03:00 TRUNCATE, 04:05 VACUUM
const msUntilTarget = (h, m) => {
    const now = new Date();
    const target = new Date(now);
    target.setHours(h, m, 0, 0);
    const daysUntilSun = (7 - now.getDay()) % 7 || 7;
    target.setDate(target.getDate() + daysUntilSun);
    return target.getTime() - now.getTime();
};

setTimeout(() => {
    walTruncate();
    setInterval(walTruncate, 7 * 24 * 3600 * 1000);
}, msUntilTarget(3, 0));

setTimeout(() => {
    vacuumIfNeeded();
    setInterval(vacuumIfNeeded, 7 * 24 * 3600 * 1000);
}, msUntilTarget(4, 5));

module.exports = db;
