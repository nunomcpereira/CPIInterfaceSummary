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
// For local reasoning models (e.g. Qwen3 via LM Studio): send enable_thinking=false
// and prefix prompts with /no_think. Leave off for OpenAI, which may reject the field.
const LLM_DISABLE_THINKING = ['1', 'true', 'yes', 'on']
    .includes(String(process.env.LLM_DISABLE_THINKING || '').trim().toLowerCase());
const NO_THINK_PREFIX = LLM_DISABLE_THINKING ? '/no_think ' : '';
// Debug: log the attachment findings block verbatim (see attachmentInsights.js).
const LOG_ATTACHMENT_DETAILS = ['1', 'true', 'yes', 'on']
    .includes(String(process.env.LLM_LOG_ATTACHMENT_DETAILS || '').trim().toLowerCase());
console.log(`[LLM Service] Using model "${LLM_MODEL}" at "${LLM_API_BASE}" (OpenAI API key configured: ${!!OPENAI_API_KEY})`);
try {
    const parsedBase = new URL(LLM_API_BASE);
    if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
        throw new Error(`unsupported protocol ${parsedBase.protocol}`);
    }
} catch (e) {
    console.error(`[LLM Service] LLM_API_BASE is not a valid http(s) URL (${LLM_API_BASE}): ${e.message}`);
}
// ── LLM query log file ──────────────────────────
// Query/response bodies can contain SAP error payloads and configuration
// details, so keep the log file restricted to the owner instead of the
// process's default umask-derived permissions.
const APP_ROOT = path.join(__dirname, '..');
const LOG_PATH = path.join(APP_ROOT, 'llm.log');
// LOG_PATH is built from a fixed constant, never from request/env input, so
// it can't actually traverse anywhere — this containment check is
// defense-in-depth in case that ever changes, not a fix for a live bug.
if (!(LOG_PATH === APP_ROOT || LOG_PATH.startsWith(APP_ROOT + path.sep))) {
    throw new Error(`Refusing to log outside app root: ${LOG_PATH}`);
}

// System/user/response bodies pass through CPI message content — which can
// carry embedded credentials, tokens, or SAP connection secrets from the
// integration flow being summarized — so they're redacted before ever
// touching disk, not just protected by file permissions (0600 below is
// defense-in-depth for whatever survives redaction, not the primary control).
const SENSITIVE_PATTERNS = [
    // Separator runs are bounded ({1,10}) and the value class excludes ":" / "="
    // so the two adjacent quantifiers can't overlap and backtrack polynomially.
    /(authorization[ \t]{0,10}:?[ \t]{0,10}bearer[ \t]{1,10})[a-z0-9._-]+/gi,
    /(api[_-]?key["'\s:=]{1,10})[^\s"',;:=]{6,}/gi,
    /(password["'\s:=]{1,10})[^\s"',;:=]{4,}/gi,
    /(secret["'\s:=]{1,10})[^\s"',;:=]{6,}/gi,
    /(token["'\s:=]{1,10})[^\s"',;:=]{10,}/gi,
];

function redactSensitive(text) {
    if (!text) return text;
    let out = String(text);
    for (const pattern of SENSITIVE_PATTERNS) {
        out = out.replace(pattern, '$1[REDACTED]');
    }
    return out;
}

function logLlm(entry) {
    const ts = new Date().toISOString();
    const line = `\n${'═'.repeat(80)}\n[${ts}]  ${entry.type || 'QUERY'}\n`
        + `Model : ${LLM_MODEL}\n`
        + `System: ${redactSensitive(entry.systemPrompt) || '–'}\n`
        + `User  : ${redactSensitive(entry.userMessage) || '–'}\n`
        + `Tokens: max=${entry.maxTokens || '?'}  temp=${entry.temperature || '?'}\n`
        + `Status: ${entry.status || '?'}  (${entry.durationMs || 0} ms)\n`
        + `Response:\n${redactSensitive(entry.response) || '(none)'}\n`;
    try {
        fs.appendFileSync(LOG_PATH, line, { encoding: 'utf-8', mode: 0o600 });
    } catch { /* ignore write errors */ }
}

// "Configured" means the user explicitly pointed at an LLM (OpenAI key, or
// an explicit base URL for a local/self-hosted OpenAI-compatible server) —
// not just the http://127.0.0.1:8050/v1 fallback nobody asked for. This
// gates whether the frontend attempts AI insight calls at all.
const LLM_CONFIGURED = !!(
    OPENAI_API_KEY
    || process.env.LLM_API_KEY
    || process.env.LLM_API_BASE
    || process.env.OPENAI_BASE_URL
    || process.env.OPENAI_API_BASE
);

function getConfiguredLlmInfo() {
    return {
        apiBase: LLM_API_BASE,
        apiKeyConfigured: !!LLM_API_KEY,
        configured: LLM_CONFIGURED,
        model: LLM_MODEL,
        provider: OPENAI_API_KEY ? 'openai' : 'openai-compatible'
    };
}

/**
 * Generic chat completion call to local LLM.
 */
// logUserMessage: what llm.log records for the user turn (defaults to the real
// message). Lets callers keep content out of the log that still goes to the model.
async function chatCompletion(systemPrompt, userMessage, { maxTokens = 2000, temperature = 0.3, logType = 'QUERY', logUserMessage = userMessage } = {}) {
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
            temperature,
            ...(LLM_DISABLE_THINKING ? { enable_thinking: false } : {})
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
        const rawContent = (choice && choice.message && choice.message.content) || '';
        // Reasoning models may still emit <think>…</think> blocks; never show them.
        const content = rawContent.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        logLlm({ type: logType, systemPrompt, userMessage: logUserMessage, maxTokens, temperature, status: 'OK', durationMs: Date.now() - start, response: content });
        return content;
    } catch (err) {
        logLlm({ type: logType, systemPrompt, userMessage: logUserMessage, maxTokens, temperature, status: `ERROR: ${err.message}`, durationMs: Date.now() - start, response: '' });
        console.error('[LLM] call failed:', err.message);
        throw new Error('LLM unavailable');
    }
}

/**
 * Given an MPL error message, produce an insight on probable cause and resolution.
 */
/**
 * attachmentContext: optional troubleshooting findings already extracted (and
 * redacted) from the MPL's attachments by attachmentInsights.js. It is sent to
 * the model but never written to llm.log.
 */
async function getMplFailureInsight(errorMessage, { iflowName = '', status = '', attachmentContext = '' } = {}) {
    const hasAttachments = Boolean(attachmentContext && attachmentContext.trim());
    const systemPrompt = `${NO_THINK_PREFIX}You are an SAP Cloud Integration (CPI) expert. 
You analyze message processing log errors and provide concise, actionable insights.
Focus on:
- What the error means in plain language
- Probable root cause
- Suggested resolution steps${hasAttachments ? `
You may also receive troubleshooting findings extracted from the message's attachments.
Use them to sharpen the root cause, but describe them in your own words: never quote
attachment content verbatim and never repeat identifiers, payload data or personal data from it.` : ''}
Keep your answer under ${hasAttachments ? 200 : 150} words. Use bullet points.`;

    const baseMsg = `${NO_THINK_PREFIX}Integration Flow: ${iflowName || 'unknown'}
Status: ${status || 'FAILED'}
Error Message:
${errorMessage}`;
    const ask = '\n\nProvide an insight on this failure and suggest resolution steps.';

    const attachmentBlock = hasAttachments
        ? `\n\nTroubleshooting findings from the message attachments (for analysis only, do not quote):\n<<<\n${attachmentContext}\n>>>`
        : '';
    const loggedBlock = !hasAttachments ? ''
        : LOG_ATTACHMENT_DETAILS ? attachmentBlock
        : `\n\n[attachment findings omitted from log: ${attachmentContext.split('\n').length} line(s); set LLM_LOG_ATTACHMENT_DETAILS=true to log them]`;

    return chatCompletion(systemPrompt, baseMsg + attachmentBlock + ask, {
        logType: 'MPL_INSIGHT',
        logUserMessage: baseMsg + loggedBlock + ask
    });
}

/**
 * Deterministic extraction of URLs and sap-client from external parameters.
 * No LLM needed — pure regex matching.
 *
 * Returns { urls: [{key, value}], sapClient: string }
 */
// Caps how much of a parameter value/key the regexes below ever see, since
// these values come from CPI message parameters, not code the app controls.
const MAX_PARAM_SCAN_LEN = 500;

// Each DNS label is bounded to {0,61} (the real max label length minus its
// two fixed chars) instead of the previous unbounded `[a-z0-9-]*` nested
// inside an outer `{2,}` repetition — that combination let a long,
// non-matching domain-like input backtrack catastrophically. A bounded
// quantifier can't blow up the same way, on top of the length cap above.
const DOMAIN_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';

function extractURLsAndClient(parameters) {
    const urlRegex = new RegExp(
        `(?:https?|ftp)://[^\\s,;'"]+|(?:${DOMAIN_LABEL}\\.){2,}[a-z]{2,}(?::\\d+)?(?:/[^\\s,;'"]*)?`,
        'i'
    );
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
        const key = (p.ParameterKey || p.parameterKey || p.key || '').toString().trim().slice(0, MAX_PARAM_SCAN_LEN);
        const val = (p.ParameterValue || p.parameterValue || p.value || '').toString().trim().slice(0, MAX_PARAM_SCAN_LEN);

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

/**
 * Debug-only: write the per-attachment diagnostic report as its own llm.log
 * entry (also when the insight is served from cache and no LLM call happens).
 */
function logAttachmentReport({ env = '', messageGuid = '', iflowName = '', report = '' } = {}) {
    if (!LOG_ATTACHMENT_DETAILS || !report) return;
    const ts = new Date().toISOString();
    const line = `\n${'═'.repeat(80)}\n[${ts}]  ATTACHMENTS\n`
        + `Message: ${env} / ${iflowName || '?'} / ${messageGuid}\n`
        + `${redactSensitive(report)}\n`;
    try {
        fs.appendFileSync(LOG_PATH, line, { encoding: 'utf-8', mode: 0o600 });
    } catch { /* ignore write errors */ }
}

module.exports = {
    redactSensitive,
    logAttachmentReport,
    getConfiguredLlmInfo,
    getMplFailureInsight,
    extractURLsAndClient
};
