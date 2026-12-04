require('../support/env');
// Must be set before server/index.js is required (read at module load).
process.env.PACKAGE_NAME_PREFIX = 'fer';
process.env.DOCS_AND_TAGS_URL = 'https://fake-docs.test/docsAndTags.csv';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');
const request = require('supertest');
const { app, loadDocsFromUrl } = require('../../server/index');

before(() => {
    nock.disableNetConnect();
    nock.enableNetConnect('127.0.0.1');
});

after(() => {
    nock.enableNetConnect();
    nock.cleanAll();
});

test('GET /api/packages merges CSV rows with CPI-only packages and applies PACKAGE_NAME_PREFIX', async (t) => {
    t.after(() => nock.cleanAll());

    nock('https://fake-docs.test')
        .get('/docsAndTags.csv')
        .reply(200, [
            '"Package Name";"Globe ID";"Globe Ref";"QDocs Link";"MID references";"JIRA references"',
            '"FER_Orders";"G1";"R1";"https://docs/orders";"MID-1";"JIRA-1"',
            '"OTHER_Csv";"G2";"R2";"";"MID-2";""'
        ].join('\n'));
    await loadDocsFromUrl();

    nock('https://fake-dev-cpi.test')
        .post('/oauth/token')
        .reply(200, { access_token: 'fake-token', expires_in: 3600 });
    nock('https://fake-dev-cpi.test')
        .get('/api/v1/IntegrationPackages')
        .query(true)
        .reply(200, { d: { results: [
            { Id: 'FER_Orders_id', Name: 'FER_Orders', ShortText: 'Orders from CPI' },
            { Id: 'FER_Invoices_id', Name: 'FER_Invoices', Description: '<p>Invoices</p>' },
            { Id: 'SAP_Standard', Name: 'SAP_Standard', ShortText: 'filtered out' }
        ] } });

    const res = await request(app).get('/api/packages');
    assert.equal(res.status, 200);
    assert.equal(res.body.docsEnabled, true);
    assert.deepEqual(res.body.packages, [
        { packageName: 'FER_Invoices', midReferences: '', qDocsLink: '', jiraReferences: '', description: 'Invoices' },
        { packageName: 'FER_Orders', midReferences: 'MID-1', qDocsLink: 'https://docs/orders', jiraReferences: 'JIRA-1', description: 'Orders from CPI' }
    ]);
});
