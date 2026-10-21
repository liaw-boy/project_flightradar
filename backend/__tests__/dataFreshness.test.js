'use strict';
const express = require('express');
const request = require('supertest');
const { registerHealthRoutes, DATA_FRESHNESS_THRESHOLDS } = require('../routes/health');

function appWith(jobs) {
    const app = express();
    // Only /api/data-freshness is exercised; the admin routes just need a middleware to register.
    registerHealthRoutes(app, { syncLog: { getAll: () => jobs }, requireAdminAccess: (req, res) => res.sendStatus(401) });
    return app;
}

describe('/api/data-freshness', () => {
    const saved = process.env.FIDS_BOARD_ENABLED;
    afterEach(() => { if (saved === undefined) delete process.env.FIDS_BOARD_ENABLED; else process.env.FIDS_BOARD_ENABLED = saved; });

    // Every job fresh except TDX, which has never succeeded.
    const fresh = new Date().toISOString();
    const jobs = Object.fromEntries(Object.keys(DATA_FRESHNESS_THRESHOLDS).filter(j => j !== 'tdx').map(j => [j, { lastSuccess: fresh }]));

    test('a stale TDX job does not mark data stale while fids-board is paused', async () => {
        delete process.env.FIDS_BOARD_ENABLED;
        const res = await request(appWith(jobs)).get('/api/data-freshness');
        expect(res.status).toBe(200);
        expect(res.body.anyStale).toBe(false);
        expect(res.body.jobs.tdx).toBeUndefined();
    });

    test('with fids-board enabled a stale TDX job is reported', async () => {
        process.env.FIDS_BOARD_ENABLED = '1';
        const res = await request(appWith(jobs)).get('/api/data-freshness');
        expect(res.body.anyStale).toBe(true);
        expect(res.body.jobs.tdx.stale).toBe(true);
    });

    test('other stale jobs still count while fids-board is paused', async () => {
        delete process.env.FIDS_BOARD_ENABLED;
        const someJob = Object.keys(jobs)[0];
        const res = await request(appWith({ ...jobs, [someJob]: {} })).get('/api/data-freshness');
        expect(res.body.anyStale).toBe(true);
    });
});
