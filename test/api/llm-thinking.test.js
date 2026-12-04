require('../support/env');
// Must be set before server/llmService.js is required (read at module load).
process.env.LLM_API_BASE = 'http://fake-llm.test/v1';
process.env.LLM_MODEL = 'qwen3-test';
process.env.LLM_DISABLE_THINKING = 'true';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');
const llmService = require('../../server/llmService');

before(() => nock.disableNetConnect());
after(() => {
    nock.enableNetConnect();
    nock.cleanAll();
});

test('LLM_DISABLE_THINKING sends enable_thinking=false, /no_think prompts, and strips <think> blocks', async (t) => {
    t.after(() => nock.cleanAll());

    let sentBody;
    nock('http://fake-llm.test')
        .post('/v1/chat/completions', body => { sentBody = body; return true; })
        .reply(200, { choices: [{ message: { content: '<think>internal reasoning</think>\n- Check the receiver URL' } }] });

    const insight = await llmService.getMplFailureInsight('Connection refused', { iflowName: 'FER_Orders' });

    assert.equal(insight, '- Check the receiver URL');
    assert.equal(sentBody.enable_thinking, false);
    assert.ok(sentBody.messages[0].content.startsWith('/no_think '));
    assert.ok(sentBody.messages[1].content.startsWith('/no_think '));
});
