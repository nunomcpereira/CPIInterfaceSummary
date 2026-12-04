require('../support/env');
process.env.ATTACHMENT_MAX_BYTES = '1000';
process.env.ATTACHMENT_TOTAL_MAX_BYTES = '1500';
process.env.ATTACHMENT_CONTEXT_MAX_CHARS = '400';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    collectForMessage,
    extractTroubleshootingInfo,
    buildAttachmentContext
} = require('../../server/attachmentInsights');

test('extracts ranked troubleshooting lines, drops stack frames and noise, redacts secrets', () => {
    const text = [
        '<Order><Id>4711</Id><Customer>ACME Corp</Customer></Order>',
        'Receiver returned HTTP 503 Service Unavailable',
        'com.sap.it.rt.adapter.http.api.exception.HttpResponseException: An internal server error occured',
        '    at com.sap.Foo.bar(Foo.java:42)',
        'Caused by: java.net.SocketTimeoutException: Read timed out',
        'password=SuperSecret123 rejected by backend'
    ].join('\n');

    const findings = extractTroubleshootingInfo(text);
    const lines = findings.map(f => f.text);

    assert.ok(lines.some(l => l.startsWith('Caused by:')));
    assert.ok(lines.some(l => l.includes('HttpResponseException')));
    assert.ok(lines.every(l => !l.includes('Foo.java')), 'stack frames are dropped');
    assert.ok(lines.every(l => !l.includes('ACME')), 'business payload without signals is not extracted');
    assert.ok(lines.every(l => !l.includes('SuperSecret123')), 'secrets are redacted');
    assert.equal(findings[0].rank, 0, 'strongest signals first');
});

test('splits minified single-line payloads and caps each finding length', () => {
    const fields = Array.from({ length: 60 }, (_, i) => `"field${i}":"value ${i}"`);
    fields.splice(30, 0, `"error":"Material ${'X'.repeat(500)} not found"`);
    const findings = extractTroubleshootingInfo(`{${fields.join(',')}}`);
    assert.equal(findings.length, 1);
    assert.ok(findings[0].text.length <= 301);
});

test('final context is capped and reports omitted findings', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ rank: 1, text: `Error number ${i} occurred in mapping step` }));
    const context = buildAttachmentContext([{ label: 'attachment 1', findings: many }]);
    assert.ok(context.length <= 400 + 80);
    assert.match(context, /more finding\(s\) omitted/);
});

test('collectForMessage checks size before download, skips binary, respects total budget', async () => {
    const downloaded = [];
    const fakeApi = {
        async getMessageAttachments() {
            return [
                { id: 'big', name: 'huge payload', contentType: 'text/plain', size: 50_000 },       // over per-attachment cap
                { id: 'zip', name: 'archive', contentType: 'application/zip', size: 100 },          // binary type
                { id: 'err', name: 'error response', contentType: 'application/json', size: 120 },
                { id: 'ok', name: 'request', contentType: 'text/xml', size: 200 },
                { id: 'over-budget', name: 'last', contentType: 'text/plain', size: 900 }           // would exceed total budget
            ];
        },
        async getMessageAttachmentContent(_env, id) {
            downloaded.push(id);
            if (id === 'err') return '{"error":{"code":"500","message":"Internal Server Error: backend failed"}}';
            if (id === 'ok') return '<Request><Item>1</Item></Request>'.padEnd(1300, ' ');
            return 'Error: should never be downloaded';
        }
    };

    const { context, stats } = await collectForMessage('DEV', 'GUID-test-1', fakeApi);

    assert.deepEqual(downloaded, ['err', 'ok'], 'oversized, binary and over-budget attachments are never downloaded');
    assert.deepEqual(stats, { total: 5, checked: 2, withFindings: 1, skipped: 3 });
    assert.match(context, /Internal Server Error/);
    assert.doesNotMatch(context, /error response|huge payload/, 'attachment names are not disclosed');
});

test('collectForMessage never throws when listing fails', async () => {
    const fakeApi = { async getMessageAttachments() { throw new Error('403'); } };
    const result = await collectForMessage('DEV', 'GUID-test-2', fakeApi);
    assert.deepEqual(result, { context: '', stats: { total: 0, checked: 0, withFindings: 0, skipped: 0 }, report: '' });
});

test('XML/JSON error responses: signal in the element name, cause in the text, siblings excluded', () => {
    const xml = '<?xml version="1.0"?><order-header><errors><error><message>Ship-to AU000 is inactive</message>'
        + '<code>AU000</code></error></errors><supplier-name>ACME Pty</supplier-name></order-header>';
    const xmlLines = extractTroubleshootingInfo(xml).map(f => f.text);
    assert.ok(xmlLines.includes('error/message: Ship-to AU000 is inactive'));
    assert.ok(xmlLines.includes('error/code: AU000'));
    assert.ok(xmlLines.every(l => !l.includes('ACME')), 'payload siblings are not extracted');

    const attr = extractTroubleshootingInfo('<resp><item errorMessage="Legal entity AU000 not found"/><total>42</total></resp>');
    assert.deepEqual(attr.map(f => f.text), ['item/errorMessage: Legal entity AU000 not found']);

    const json = extractTroubleshootingInfo(JSON.stringify({ errors: [{ message: 'Currency AU000 not valid' }], customer: 'ACME' }));
    assert.deepEqual(json.map(f => f.text), ['errors/message: Currency AU000 not valid']);
});

test('CDATA-wrapped error responses are unwrapped and parsed (XML, JSON or text)', () => {
    const xmlInCdata = '<?xml version="1.0"?>\n<![CDATA[<errors><error>Account AU000 is inactive</error></errors>]]>';
    assert.deepEqual(extractTroubleshootingInfo(xmlInCdata).map(f => f.text), ['errors/error: Account AU000 is inactive']);

    const jsonInCdata = '<response><![CDATA[{"errors":{"message":"Supplier AU000 not found"},"po":"4500001"}]]></response>';
    assert.deepEqual(extractTroubleshootingInfo(jsonInCdata).map(f => f.text), ['errors/message: Supplier AU000 not found']);

    const textInCdata = '<log><![CDATA[step 1 ok\nERROR: Chart of accounts AU000 invalid\nstep 3 ok]]></log>';
    assert.deepEqual(extractTroubleshootingInfo(textInCdata).map(f => f.text), ['log: ERROR: Chart of accounts AU000 invalid']);

    assert.deepEqual(extractTroubleshootingInfo('<a><!-- error in comment --><b>fine</b></a>'), [], 'comments are skipped');
});
