require('../support/env');
process.env.LLM_LOG_ATTACHMENT_DETAILS = 'true';
process.env.ATTACHMENT_MAX_BYTES = '1000';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { collectForMessage } = require('../../server/attachmentInsights');

test('debug report explains every attachment: skip reasons, findings, preview for misses', async () => {
    const fakeApi = {
        async getMessageAttachments() {
            return [
                { id: 'a', name: 'Coupa response', contentType: 'application/xml', size: 120 },
                { id: 'b', name: 'Payload', contentType: 'application/xml', size: 90 },
                { id: 'c', name: 'Big', contentType: 'text/plain', size: 5000 },
                { id: 'd', name: 'Zip', contentType: 'application/zip', size: 10 }
            ];
        },
        async getMessageAttachmentContent(_env, id) {
            return id === 'a'
                ? '<errors><error>Account AU000 is inactive</error></errors>'
                : '<PO><Number>4500001</Number><Plant>1000</Plant></PO>';
        }
    };
    const { report, stats } = await collectForMessage('PROD', 'GUID-report-1', fakeApi);

    assert.deepEqual(stats, { total: 4, checked: 2, withFindings: 1, skipped: 2 });
    assert.match(report, /#1 "Coupa response".*→ sent as \[attachment 1\]/);
    assert.match(report, /\[rank 1\] errors\/error: Account AU000 is inactive/);
    assert.match(report, /#2 "Payload"[\s\S]*No line matched[\s\S]*<PO><Number>4500001/);
    assert.match(report, /#3 "Big"[\s\S]*SKIPPED: listed size 5000 B > ATTACHMENT_MAX_BYTES/);
    assert.match(report, /#4 "Zip"[\s\S]*SKIPPED: content type "application\/zip"/);
});
