/**
 * llmService.js – Local LLM integration
 *
 * Calls an OpenAI-compatible chat completion API.
 * Supports both local providers (e.g. LM Studio, Ollama) and OpenAI-hosted APIs.
 * for two purposes:
 *   1. MPL failure insight: given an error message, suggest resolution
 *   2. S4/SAP client extraction: given external parameters, extract S4 address + sap-client
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || process.env.OPENAI_API_BASE || '';
const OPENAI_MODEL = process.env.OPENAI_MODEL || '';

const LLM_API_KEY = OPENAI_API_KEY || process.env.LLM_API_KEY || '';
const LLM_API_BASE = OPENAI_BASE_URL
    || process.env.LLM_API_BASE
    || (OPENAI_API_KEY ? 'https://api.openai.com/v1' : 'http://127.0.0.1:8050/v1');
const LLM_MODEL = OPENAI_MODEL
    || process.env.LLM_MODEL
    || (OPENAI_API_KEY ? 'gpt-4.1-mini' : 'local-model');
const OPENAI_ORGANIZATION = process.env.OPENAI_ORGANIZATION || '';
const OPENAI_PROJECT = process.env.OPENAI_PROJECT || '';
console.log(`[LLM Service] Using model "${LLM_MODEL}" at "${LLM_API_BASE}" (OpenAI API key configured:) ${!!OPENAI_API_KEY})`);
// ── LLM query log file ──────────────────────────
const LOG_PATH = path.join(__dirname, '..', 'llm.log');

function logLlm(entry) {
    const ts = new Date().toISOString();
    const line = `\n${'═'.repeat(80)}\n[${ts}]  ${entry.type || 'QUERY'}\n`
        + `Model : ${LLM_MODEL}\n`
        + `System: ${entry.systemPrompt || '–'}\n`
        + `User  : ${entry.userMessage || '–'}\n`
        + `Tokens: max=${entry.maxTokens || '?'}  temp=${entry.temperature || '?'}\n`
        + `Status: ${entry.status || '?'}  (${entry.durationMs || 0} ms)\n`
        + `Response:\n${entry.response || '(none)'}\n`;
    try {
        fs.appendFileSync(LOG_PATH, line, 'utf-8');
    } catch { /* ignore write errors */ }
}

function getConfiguredLlmInfo() {
    return {
        apiBase: LLM_API_BASE,
        apiKeyConfigured: !!LLM_API_KEY,
        model: LLM_MODEL,
        provider: OPENAI_API_KEY ? 'openai' : 'openai-compatible'
    };
}

/**
 * Generic chat completion call to local LLM.
 */
async function chatCompletion(systemPrompt, userMessage, { maxTokens = 2000, temperature = 0.3, logType = 'QUERY' } = {}) {
    const start = Date.now();
    try {
        const res = await axios.post(`${LLM_API_BASE}/chat/completions`, {
            model: LLM_MODEL,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userMessage }
            ],
            max_tokens: maxTokens,
            stream: false,
            temperature
        }, {
            headers: {
                'Content-Type': 'application/json',
                ...(LLM_API_KEY ? { 'Authorization': `Bearer ${LLM_API_KEY}` } : {}),
                ...(OPENAI_ORGANIZATION ? { 'OpenAI-Organization': OPENAI_ORGANIZATION } : {}),
                ...(OPENAI_PROJECT ? { 'OpenAI-Project': OPENAI_PROJECT } : {})
            },
            timeout: 300000
        });
        const choice = res.data.choices && res.data.choices[0];
        const content = (choice && choice.message && choice.message.content) || '';
        logLlm({ type: logType, systemPrompt, userMessage, maxTokens, temperature, status: 'OK', durationMs: Date.now() - start, response: content });
        return content;
    } catch (err) {
        logLlm({ type: logType, systemPrompt, userMessage, maxTokens, temperature, status: `ERROR: ${err.message}`, durationMs: Date.now() - start, response: '' });
        console.error('[LLM] call failed:', err.message);
        throw new Error(`LLM unavailable: ${err.message}`);
    }
}

/**
 * Given an MPL error message, produce an insight on probable cause and resolution.
 */
async function getMplFailureInsight(errorMessage, { iflowName = '', status = '' } = {}) {
    const systemPrompt = `You are an SAP Cloud Integration (CPI) expert. 
You analyze message processing log errors and provide concise, actionable insights.
Focus on:
- What the error means in plain language
- Probable root cause
- Suggested resolution steps
Keep your answer under 150 words. Use bullet points.`;

    const userMsg = `Integration Flow: ${iflowName || 'unknown'}
Status: ${status || 'FAILED'}
Error Message:
${errorMessage}

Provide an insight on this failure and suggest resolution steps.`;

    return chatCompletion(systemPrompt, userMsg, { logType: 'MPL_INSIGHT' });
}

/**
 * Deterministic extraction of URLs and sap-client from external parameters.
 * No LLM needed — pure regex matching.
 *
 * Returns { urls: [{key, value}], sapClient: string }
 */
function extractURLsAndClient(parameters) {
    const urlRegex = /(?:https?|ftp):\/\/[^\s,;'"]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){2,}[a-z]{2,}(?::\d+)?(?:\/[^\s,;'"]*)?/i;
    // Match sap-client=NNN inside parameter values (e.g. "sap-client=100" or "sap-client=200")
    const sapClientValueRegex = /sap-client=(\d+)/i;
    // Match parameter keys that contain both "sap" and "client" (e.g. sap-client, sap_client, SapClient)
    const sapClientKeyRegex = /sap.+client|client.+sap/i;

    function looksLikeJavaPackage(value) {
        if (!value) return false;
        if (/^(?:https?|ftp):\/\//i.test(value)) return false;
        if (!/^(?:com|org)\./i.test(value)) return false;
        return /^(?:com|org)(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/i.test(value);
    }

    const urls = [];
    const seen = new Set();
    let sapClient = '';

    for (const p of parameters) {
        const key = (p.ParameterKey || p.parameterKey || p.key || '').toString().trim();
        const val = (p.ParameterValue || p.parameterValue || p.value || '').toString().trim();

        // Extract URLs from the value
        const urlMatch = val.match(urlRegex);
        if (urlMatch) {
            const url = urlMatch[0];
            if (!looksLikeJavaPackage(url) && !seen.has(url)) {
                seen.add(url);
                urls.push({ key, url });
            }
        }

        // Extract sap-client: match by key name (e.g. sap-client, sap_client, SapClient)
        // or by "sap-client=NNN" pattern inside the value
        if (!sapClient) {
            if (sapClientKeyRegex.test(key) && val) {
                sapClient = val;
            } else {
                const clientMatch = val.match(sapClientValueRegex);
                if (clientMatch) {
                    sapClient = clientMatch[1];
                }
            }
        }
    }

    return { urls, sapClient };
}

module.exports = {
    getConfiguredLlmInfo,
    getMplFailureInsight,
    extractURLsAndClient
};
