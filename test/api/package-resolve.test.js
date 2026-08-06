require('../support/env');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');
const request = require('supertest');
const { app } = require('../../server/index');

before(() => {
    nock.disableNetConnect();
    nock.enableNetConnect('127.0.0.1'); // allow supertest's local ephemeral server
});

after(() => {
    nock.enableNetConnect();
    nock.cleanAll();
});

test('GET /api/DEV/resolve-package/:nameOrId resolves by name via CPI tenant', async (t) => {
    t.after(() => nock.cleanAll());

    nock('https://fake-dev-cpi.test')
        .post('/oauth/token')
        .reply(200, { access_token: 'fake-token', expires_in: 3600 });

    // 1) direct-by-id lookup fails
    nock('https://fake-dev-cpi.test')
        .get("/api/v1/IntegrationPackages('MyFlow')")
        .reply(404, { error: 'not found' });

    // 2) falls back to listing all packages, finds by Name
    nock('https://fake-dev-cpi.test')
        .get('/api/v1/IntegrationPackages')
        .query(true)
        .reply(200, {
            d: {
                results: [
                    { Id: 'PKG_TECH_ID', Name: 'MyFlow', ShortText: '', Description: '', Version: '1.0.0', Vendor: 'sap.com' }
                ]
            }
        });

    const res = await request(app).get('/api/DEV/resolve-package/MyFlow');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { packageId: 'PKG_TECH_ID', packageName: 'MyFlow' });
});

test('GET /api/DEV/resolve-package/:nameOrId returns 404 when package is unknown', async (t) => {
    t.after(() => nock.cleanAll());

    nock('https://fake-dev-cpi.test')
        .get("/api/v1/IntegrationPackages('DoesNotExist')")
        .reply(404, { error: 'not found' });

    nock('https://fake-dev-cpi.test')
        .get('/api/v1/IntegrationPackages')
        .query(true)
        .reply(200, { d: { results: [] } });

    const res = await request(app).get('/api/DEV/resolve-package/DoesNotExist');
    assert.equal(res.status, 404);
    assert.match(res.body.error, /not found on DEV/);
});
