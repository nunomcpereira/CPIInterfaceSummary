require('../support/env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app } = require('../../server/index');

// DOCS_AND_TAGS_URL is unset in the test env, so csvRows stays empty —
// this exercises the "not found" branch of both routes without a live fetch.

test('GET /api/resolve-mid/:mid returns not-found when docs are disabled', async () => {
    const res = await request(app).get('/api/resolve-mid/MID-965');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { found: false, packageName: null });
});

test('GET /api/package-meta/:packageName returns not-found when docs are disabled', async () => {
    const res = await request(app).get('/api/package-meta/SomePackage');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { found: false, qDocsLink: '', midReferences: '', jiraReferences: '' });
});
