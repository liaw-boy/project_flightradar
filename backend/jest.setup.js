'use strict';
// Runs before every test file. Points each file-backed store at a scratch
// directory so unit tests never open or overwrite production data
// (data/aerostrat.db, data/aircraft_cache.json, data/sync-status.json, logs/).
// The tests that hit a running server (api/stress/user-journey) are unaffected.
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '.jest-tmp', String(process.env.JEST_WORKER_ID || '0'));
fs.mkdirSync(dir, { recursive: true });

process.env.AEROSTRAT_DB_PATH = path.join(dir, 'aerostrat.db');
process.env.AIRCRAFT_CACHE_PATH = path.join(dir, 'aircraft_cache.json');
process.env.SYNC_STATUS_PATH = path.join(dir, 'sync-status.json');
process.env.SYNC_ERROR_LOG_PATH = path.join(dir, 'sync-errors.log');
process.env.CB_STATE_FILE = path.join(dir, 'circuit-breaker-state.json');
process.env.AEROSTRAT_LOG_DIR = path.join(dir, 'logs');
