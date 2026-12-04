require('../support/env');
// Must be set before server modules are required.
process.env.LLM_API_BASE = 'http://fake-llm.test/v1';
process.env.LLM_MODEL = 'test-model';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const nock = require('nock');
const request = require('supertest');
const { app } = require('../../server/index');

const LLM_LOG = path.join(__dirname, '..', '..', 'llm.log');
const SECRET_PAYLOAD = 'CUSTOMER-IBAN-DE89370400440532013000';

before(() => {
    nock.disableNetConnect();
    nock.enableNetConnect('127.0.0.1');
});
after(() => {
    nock.enableNetConnect();
    nock.cleanAll();
});

test('POST /api/llm/mpl-insight mines attachments server-side and never discloses them', async (t) => {
    t.after(() => nock.cleanAll());
    const guid = 'AGm4TestGuid0001';
    // Unique error text so the insight cache can't answer from a previous run.
    const errorMessage = `Mapping failed in step 3 (run ${Date.now()})`;

    nock('https://fake-dev-cpi.test').post('/oauth/token').reply(200, { access_token: 't', expires_in: 3600 });
    nock('https://fake-dev-cpi.test')
        .get(`/api/v1/MessageProcessingLogs('${guid}')/Attachments`).query(true)
        .reply(200, { d: { results: [
            { Id: 'att-1', Name: 'Receiver response', ContentType: 'application/xml', PayloadSize: 200 },
            { Id: 'att-2', Name: 'Full payload', ContentType: 'text/plain', PayloadSize: 50 * 1024 * 1024 }
        ] } });
    nock('https://fake-dev-cpi.test')
        .get("/api/v1/MessageProcessingLogAttachments('att-1')/$value")
        .reply(200, `<Fault><faultstring>Material 4711 is blocked for plant 1000</faultstring><Account>${SECRET_PAYLOAD}</Account></Fault>`);
    // att-2 is 50 MB: no nock for it, so any download attempt would fail the test (net is disabled).

    let llmBody;
    nock('http://fake-llm.test')
        .post('/v1/chat/completions', body => { llmBody = body; return true; })
        .reply(200, { choices: [{ message: { content: '- The material is blocked for the plant.' } }] });

    const res = await request(app)
        .post('/api/llm/mpl-insight')
        .send({ errorMessage, iflowName: 'FER_Orders', status: 'FAILED', messageGuid: guid, env: 'DEV' });

    assert.equal(res.status, 200);
    assert.equal(res.body.insight, '- The material is blocked for the plant.');
    assert.deepEqual(res.body.attachments, { total: 2, checked: 1, withFindings: 1, skipped: 1 });

    // Browser response: counts only.
    const responseText = JSON.stringify(res.body);
    assert.doesNotMatch(responseText, /faultstring|blocked for plant|Receiver response/);

    // LLM got the extracted finding, but not the non-signal payload line.
    const userMsg = llmBody.messages[1].content;
    assert.match(userMsg, /Material 4711 is blocked for plant 1000/);
    assert.ok(!userMsg.includes(SECRET_PAYLOAD), 'non-troubleshooting payload is not sent to the LLM');
    assert.match(llmBody.messages[0].content, /never quote/);

    // llm.log records a placeholder, not the findings.
    const logTail = fs.readFileSync(LLM_LOG, 'utf8').slice(-4000);
    assert.match(logTail, /attachment findings omitted from log/);
    assert.doesNotMatch(logTail, /blocked for plant/);
});

test('summary route rejects invalid or inverted custom ranges', async () => {
    const bad = await request(app).get("/api/DEV/package/P1/summary?dateFrom=2026-01-01T00:00:00Z&dateTo=not-a-date");
    assert.equal(bad.status, 400);
    const inverted = await request(app).get('/api/DEV/package/P1/summary?dateFrom=2026-02-01T00:00:00Z&dateTo=2026-01-01T00:00:00Z');
    assert.equal(inverted.status, 400);
    const injection = await request(app).get("/api/DEV/package/P1/summary?dateFrom=2026-01-01' or 1 eq 1");
    assert.equal(injection.status, 400);
});
