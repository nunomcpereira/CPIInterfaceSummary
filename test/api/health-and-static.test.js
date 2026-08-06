require('../support/env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app } = require('../../server/index');

test('GET /api/health returns ok status', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
});

test('GET /api/environments returns configured envs', async () => {
    const res = await request(app).get('/api/environments');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map(e => e.id).sort(), ['ALL', 'DEV', 'TEST']);
});

test('GET /api/:env/packages rejects unknown environment', async () => {
    const res = await request(app).get('/api/PROD/packages');
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Invalid environment/);
});

test('GET /api/cache/stats returns cache stats shape', async () => {
    const res = await request(app).get('/api/cache/stats');
    assert.equal(res.status, 200);
});

test('unknown route falls back to SPA index.html', async () => {
    const res = await request(app).get('/some/spa/route');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /html/);
});
