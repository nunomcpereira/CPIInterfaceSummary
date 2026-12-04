/**
 * SAP CPI Interface Summary – Express Server
 *
 * Backend proxy: credentials never reach the browser.
 * Loads docsAndTags.csv for MID→Package resolution.
 * Integrates local LLM for failure insights and S4 address extraction.
 */

require('dotenv').config();

// Opt-in escape hatch for networks that re-sign TLS (corporate proxies, self-signed
// tenants). Disables certificate validation for ALL outbound HTTPS calls in this
// process (CPI, OAuth, LLM). Prefer NODE_EXTRA_CA_CERTS when the CA is available.
if (String(process.env.ALLOW_INSECURE_TLS || '').trim().toLowerCase() === 'true') {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    console.warn('[Security] ALLOW_INSECURE_TLS=true – TLS certificate validation is DISABLED for all outbound requests.');
}
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const cpiApi = require('./cpiApi');
const llmService = require('./llmService');
const insightCache = require('./insightCache');
const { logSafe } = require('./logSafe');
const attachmentInsights = require('./attachmentInsights');
const performanceLogger = require('./performanceLogger');

const app = express();
const PORT = process.env.PORT || 3000;
const DEBUG_MODE = String(process.env.MODE || '').trim().toUpperCase() === 'DEBUG';

performanceLogger.configure({ enabled: DEBUG_MODE });

app.use(cors());
app.use(express.json());

app.use('/api', (req, res, next) => {
    if (!DEBUG_MODE || req.path === '/performance') {
        return next();
    }

    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        void performanceLogger.logRequest({
            method: req.method,
            path: req.originalUrl,
            statusCode: res.statusCode,
            durationMs: Number(durationMs.toFixed(2)),
            query: req.query || {}
        });
    });

    next();
});

// ── Serve frontend ──────────────────────────────
app.use(express.static(path.join(__dirname, '..', 'public')));

// ── Supported environments ──────────────────────
const DEFAULT_ENVIRONMENTS = ['DEV', 'TEST', 'PREPROD', 'PROD'];
const DEFAULT_MPL_ADDITIONAL_FILTERS = ['IdTech', 'IdBusiness', 'SAP_Receiver'];

function parseOptionalBoolean(rawValue, defaultValue = true) {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
        return defaultValue;
    }

    const normalized = String(rawValue).trim().toLowerCase();
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    return defaultValue;
}

function parseConfiguredList(rawValue) {
    return String(rawValue || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
}

function parseEnvironmentList(rawValue) {
    const parsed = parseConfiguredList(rawValue)
        .map(env => env.toUpperCase())
        .filter(Boolean);

    return parsed.length ? [...new Set(parsed)] : DEFAULT_ENVIRONMENTS;
}

const ENVIRONMENTS = parseEnvironmentList(process.env.ENVIRONMENTS);
const MPL_ADDITIONAL_FILTERS = (() => {
    if (Object.prototype.hasOwnProperty.call(process.env, 'MPL_SEARCH_ADDITIONAL_FILTERS')) {
        return [...new Set(parseConfiguredList(process.env.MPL_SEARCH_ADDITIONAL_FILTERS))];
    }
    const parsed = parseConfiguredList(process.env.MPL_SEARCH_ADDITIONAL_FILTERS);
    return parsed.length ? [...new Set(parsed)] : DEFAULT_MPL_ADDITIONAL_FILTERS;
})();
// Remove HTML tags from CPI package descriptions.
// Character scan instead of a tag regex: anything between "<" and ">" is
// dropped, and a stray "<" or ">" can never survive (no "<scr<b>ipt>" tricks).
function stripHtml(value) {
    let out = '';
    let inTag = false;
    for (const ch of String(value || '')) {
        if (ch === '<') inTag = true;
        else if (ch === '>') inTag = false;
        else if (!inTag) out += ch;
    }
    return out.trim();
}

// Optional package-name prefix filter for the package directory (e.g. "FER").
// Empty = show every package. Case-insensitive.
const PACKAGE_NAME_PREFIX = String(process.env.PACKAGE_NAME_PREFIX || '').trim().toLowerCase();
function matchesPackagePrefix(packageName) {
    if (!packageName) return false;
    return !PACKAGE_NAME_PREFIX || packageName.toLowerCase().startsWith(PACKAGE_NAME_PREFIX);
}

const UI_CONFIG = {
    showPackageOverviewHealth: parseOptionalBoolean(process.env.SHOW_PACKAGE_OVERVIEW_HEALTH, true),
    showPackageEnvironmentOverviewHealth: parseOptionalBoolean(process.env.SHOW_PACKAGE_ENVIRONMENT_OVERVIEW_HEALTH, true),
    showMplsSection: parseOptionalBoolean(process.env.SHOW_MPLS_SECTION, true),
    showConfigurationsSection: parseOptionalBoolean(process.env.SHOW_CONFIGURATIONS_SECTION, true),
    showUrlsSection: parseOptionalBoolean(process.env.SHOW_URLS_SECTION, true),
    showAiInsights: llmService.getConfiguredLlmInfo().configured
};

function validateEnv(req, res, next) {
    const env = (req.params.env || '').toUpperCase();
    if (!ENVIRONMENTS.includes(env)) {
        return res.status(400).json({ error: `Invalid environment: ${env}. Must be one of ${ENVIRONMENTS.join(', ')}` });
    }
    req.env = env;
    next();
}

/**
 * Read optional dateFrom/dateTo query params. Both must parse as dates and
 * dateFrom must not be after dateTo. Returns { dateFrom, dateTo } (ISO or null)
 * or { error } for a 400 response.
 */
function readDateRange(query) {
    const out = { dateFrom: null, dateTo: null };
    for (const key of ['dateFrom', 'dateTo']) {
        const raw = query[key];
        if (raw === undefined || raw === '') continue;
        const ms = new Date(String(raw)).getTime();
        if (typeof raw !== 'string' || !Number.isFinite(ms)) {
            return { error: `${key} must be a valid ISO date` };
        }
        out[key] = new Date(ms).toISOString();
    }
    if (out.dateFrom && out.dateTo && out.dateFrom > out.dateTo) {
        return { error: 'dateFrom must be before dateTo' };
    }
    return out;
}

// CPI message GUIDs are base64url-ish ids (e.g. AGm4-0bcyjo-_gMq…).
const MESSAGE_GUID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Logs the full error server-side but sends a generic message to the
// client, so internal details (hosts, stack traces, upstream error bodies)
// don't leak into browser-visible responses.
function sendError(res, statusCode, logPrefix, err, genericMessage) {
    console.error('%s %s', logSafe(logPrefix), logSafe(err.message));
    res.status(statusCode).json({ error: genericMessage });
}

// ═════════════════════════════════════════════════
// Docs data: loaded from DOCS_AND_TAGS_URL for MID ↔ Package mapping
// ═════════════════════════════════════════════════
let csvRows = [];

function getFirstConfiguredEnv() {
    return ENVIRONMENTS.find(env =>
        process.env[`${env}_CPI_HOST`] &&
        process.env[`${env}_CLIENT_ID`] &&
        process.env[`${env}_TOKEN_URL`] &&
        process.env[`${env}_CLIENT_SECRET`]);
}

async function loadDocsFromUrl() {
    const url = process.env.DOCS_AND_TAGS_URL;
    if (!url) {
        console.log('  ℹ️  DOCS_AND_TAGS_URL not set — MID resolution and technical documentation are disabled');
        return;
    }
    let parsedUrl;
    try {
        parsedUrl = new URL(url);
    } catch {
        console.error(`  ✗ DOCS_AND_TAGS_URL is not a valid URL: ${url}`);
        return;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        console.error(`  ✗ DOCS_AND_TAGS_URL must use http(s), got: ${parsedUrl.protocol}`);
        return;
    }
    try {
        const res = await fetch(parsedUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = await res.text();
        const lines = raw.split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) return;

        // Bound the response before parsing: an unexpectedly huge or
        // malformed CSV (compromised URL, wrong file served, etc.) should
        // degrade gracefully rather than blow up memory or produce
        // thousands of garbage rows.
        const MAX_CSV_ROWS = 20_000;
        const MAX_FIELD_LEN = 2000;
        const trimField = (v) => (v || '').slice(0, MAX_FIELD_LEN);

        // Header: "Package Name";"Globe ID";"Globe Ref";"QDocs Link";"MID references";"JIRA references"
        csvRows = lines.slice(1, 1 + MAX_CSV_ROWS).map(line => {
            const cols = line.split(';').map(c => c.replace(/^"|"$/g, '').trim());
            return {
                packageName: trimField(cols[0]),
                globeId: trimField(cols[1]),
                globeRef: trimField(cols[2]),
                qDocsLink: trimField(cols[3]),
                midReferences: trimField(cols[4]),
                jiraReferences: trimField(cols[5])
            };
        });
        console.log(`  📄  Loaded ${csvRows.length} rows from ${url}`);
    } catch (err) {
        console.warn('  ⚠️  Could not load docs data from URL:', err.message);
    }
}

// ── Health check ────────────────────────────────
app.get('/api/health', (_req, res) => {
    const configured = {};
    for (const env of ENVIRONMENTS) {
        if (!!process.env[`${env}_CPI_HOST`] && !!process.env[`${env}_CLIENT_ID`]) {
            configured[env] = true;
        }
    }
    res.json({
        status: 'ok',
        debugMode: DEBUG_MODE,
        mode: DEBUG_MODE ? 'DEBUG' : 'NORMAL',
        environments: configured,
        docsEnabled: csvRows.length > 0,
        mplAdditionalFilters: MPL_ADDITIONAL_FILTERS,
        uiConfig: UI_CONFIG
    });
});

// ── Environments list ───────────────────────────
app.get('/api/environments', (_req, res) => {
    const envs = ENVIRONMENTS
        .filter(env => !!process.env[`${env}_CPI_HOST`] && !!process.env[`${env}_CLIENT_ID`])
        .map(env => ({
            id: env,
            name: env,
            configured: true,
            host: process.env[`${env}_CPI_HOST`]
        }));
    // ALL is a special aggregation pseudo-environment shown after the real ones
    if (envs.length > 0) {
        envs.push({
            id: 'ALL',
            name: 'ALL Environments',
            configured: true,
            host: null,
            isAggregate: true
        });
    }
    res.json(envs);
});

// ═════════════════════════════════════════════════
// Package directory (from CSV)
// ═════════════════════════════════════════════════

// ── List all known packages (from CSV, enriched with CPI descriptions) ──
app.get('/api/packages', async (_req, res) => {
    const docsEnabled = csvRows.length > 0;
    const configuredEnv = getFirstConfiguredEnv();
    const packagesByKey = new Map();

    // 1) CSV rows first: they carry MID / QDocs / JIRA metadata.
    csvRows.forEach(row => {
        const packageName = (row.packageName || '').trim();
        if (!matchesPackagePrefix(packageName)) return;
        const key = packageName.toLowerCase();
        if (packagesByKey.has(key)) return;
        packagesByKey.set(key, {
            packageName,
            midReferences: row.midReferences || '',
            qDocsLink: row.qDocsLink || '',
            jiraReferences: row.jiraReferences || '',
            description: ''
        });
    });

    // 2) Merge CPI packages: fill descriptions for CSV rows, add CPI-only packages.
    if (configuredEnv) {
        try {
            const cpiPackages = await cpiApi.listAllPackages(configuredEnv);
            cpiPackages.forEach(pkg => {
                const packageName = (pkg.name || pkg.id || '').trim();
                if (!matchesPackagePrefix(packageName)) return;
                const key = packageName.toLowerCase();
                const description = pkg.shortText || stripHtml(pkg.description) || '';
                const existing = packagesByKey.get(key);
                if (existing) {
                    if (!existing.description) existing.description = description;
                    return;
                }
                packagesByKey.set(key, {
                    packageName,
                    midReferences: '',
                    qDocsLink: '',
                    jiraReferences: '',
                    description
                });
            });
        } catch (err) {
            console.error('[%s] list packages error: %s', logSafe(configuredEnv), logSafe(err.message));
            // With CSV data we can still serve a (description-less) directory.
            if (!docsEnabled) {
                return res.status(502).json({ error: err.message });
            }
        }
    }

    const packages = [...packagesByKey.values()]
        .sort((left, right) => left.packageName.localeCompare(right.packageName));
    return res.json({ docsEnabled, packages });
});

// ── Resolve MID → Package Name ──────────────────
app.get('/api/resolve-mid/:mid', (req, res) => {
    const mid = req.params.mid.toUpperCase().trim();
    const matches = csvRows.filter(r => {
        const mids = r.midReferences.toUpperCase().split(',').map(m => m.trim());
        return mids.includes(mid);
    });
    const match = matches.length > 1
        ? (matches.find(r => !/common/i.test(r.packageName)) ?? matches[0])
        : matches[0];
    if (match) {
        res.json({ found: true, packageName: match.packageName, row: match });
    } else {
        res.json({ found: false, packageName: null });
    }
});

// ── Package CSV metadata (docs link, MID, JIRA) ──
app.get('/api/package-meta/:packageName', (req, res) => {
    const name = req.params.packageName.toLowerCase().trim();
    const match = csvRows.find(r => r.packageName.toLowerCase() === name);
    if (match) {
        res.json({ found: true, qDocsLink: match.qDocsLink, midReferences: match.midReferences, jiraReferences: match.jiraReferences });
    } else {
        res.json({ found: false, qDocsLink: '', midReferences: '', jiraReferences: '' });
    }
});

// ═════════════════════════════════════════════════
// Package-level endpoints (primary flow)
// ═════════════════════════════════════════════════

// ── Resolve package name → technical id ─────────
// The frontend calls this once when entering a dashboard to get the
// CPI technical Id for a human-readable package name.
app.get('/api/:env/resolve-package/:nameOrId', validateEnv, async (req, res) => {
    try {
        const result = await cpiApi.resolvePackageId(req.env, req.params.nameOrId);
        res.json(result);
    } catch (err) {
        console.error('[%s] resolve-package error: %s', logSafe(req.env), logSafe(err.message));
        res.status(404).json({ error: err.message });
    }
});

// ── Lightweight package health summary ──────────
app.get('/api/:env/package-health/:nameOrId', validateEnv, async (req, res) => {
    try {
        const top = parseInt(req.query.top, 10) || 20;
        const dateFrom = req.query.dateFrom || null;
        const { packageId, packageName } = await cpiApi.resolvePackageId(req.env, req.params.nameOrId);
        const summary = await cpiApi.getPackageHealthSummary(req.env, packageId, {
            mplTop: top,
            mplDateFrom: dateFrom
        });
        res.json({ packageId, packageName, summary });
    } catch (err) {
        console.error('[%s] package health error: %s', logSafe(req.env), logSafe(err.message));
        res.status(502).json({ error: err.message });
    }
});

// ── List all packages from a CPI environment ────
app.get('/api/:env/packages', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.listAllPackages(req.env);
        res.json(data);
    } catch (err) {
        console.error('[%s] list packages error: %s', logSafe(req.env), logSafe(err.message));
        res.status(502).json({ error: err.message });
    }
});

// ── Package metadata ────────────────────────────
app.get('/api/:env/package/:packageId', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.getPackage(req.env, req.params.packageId);
        res.json(data);
    } catch (err) {
        console.error('[%s] package error: %s', logSafe(req.env), logSafe(err.message));
        res.status(502).json({ error: err.message });
    }
});

// ── List iFlows inside a package ────────────────
app.get('/api/:env/package/:packageId/iflows', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.getPackageIflows(req.env, req.params.packageId);
        res.json(data);
    } catch (err) {
        console.error('[%s] package iflows error: %s', logSafe(req.env), logSafe(err.message));
        res.status(502).json({ error: err.message });
    }
});

// ── Full consolidated summary ───────────────────
app.get('/api/:env/package/:packageId/summary', validateEnv, async (req, res) => {
    try {
        const top = parseInt(req.query.top) || 20;
        const status = req.query.status || null;
        const range = readDateRange(req.query);
        if (range.error) return res.status(400).json({ error: range.error });
        const data = await cpiApi.getPackageSummary(req.env, req.params.packageId, {
            mplTop: top,
            mplStatus: status,
            mplDateFrom: range.dateFrom,
            mplDateTo: range.dateTo
        });
        // Persist all MPLs from every iFlow in the summary
        for (const iflow of data) {
            if (iflow.mpls && iflow.mpls.length) {
                insightCache.saveMpls(req.env, iflow.mpls);
            }
        }
        res.json(data);
    } catch (err) {
        console.error('[%s] package summary error: %s', logSafe(req.env), logSafe(err.message));
        res.status(502).json({ error: err.message });
    }
});

// ═════════════════════════════════════════════════
// MPL detail endpoints
// ═════════════════════════════════════════════════

// ── Full MPL detail (error + headers + run steps) ─
app.get('/api/:env/mpl-detail/:messageGuid', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.getMessageDetail(req.env, req.params.messageGuid);
        // Persist error message and try to link existing cached insight
        const errMsg = data.errorInfo && data.errorInfo.message;
        const iflowName = req.query.iflow || '';
        insightCache.updateMplDetail(req.params.messageGuid, iflowName, errMsg || null);
        res.json(data);
    } catch (err) {
        console.error('[%s] mpl detail error: %s', logSafe(req.env), logSafe(err.message));
        res.status(502).json({ error: err.message });
    }
});

// ═════════════════════════════════════════════════
// LLM endpoints
// ═════════════════════════════════════════════════

// ── AI insight for a failed MPL (with cache) ────
app.post('/api/llm/mpl-insight', async (req, res) => {
    try {
        if (!UI_CONFIG.showAiInsights) {
            return res.status(503).json({ error: 'AI insights are not configured on this server' });
        }
        const { errorMessage, iflowName, status, messageGuid, env } = req.body;
        if (!errorMessage) {
            return res.status(400).json({ error: 'errorMessage is required' });
        }

        // 1. Troubleshooting context from the MPL's attachments (server-side only;
        //    raw attachment content never leaves attachmentInsights.js).
        let attachmentContext = '';
        let attachments = null;
        const envId = typeof env === 'string' ? env.toUpperCase() : '';
        if (ENVIRONMENTS.includes(envId) && typeof messageGuid === 'string' && MESSAGE_GUID_RE.test(messageGuid)) {
            const collected = await attachmentInsights.collectForMessage(envId, messageGuid);
            attachmentContext = collected.context;
            attachments = collected.stats; // counts only
            // Debug report goes to llm.log only (no-op unless LLM_LOG_ATTACHMENT_DETAILS=true).
            llmService.logAttachmentReport({ env: envId, messageGuid, iflowName, report: collected.report });
        }

        // The cache key covers the attachment findings too, so the same error
        // with different attachment evidence gets its own insight.
        const cacheText = attachmentContext ? `${errorMessage}\n\n[attachments]\n${attachmentContext}` : errorMessage;

        // 2. Check cache first
        const cached = insightCache.get(cacheText, iflowName);
        if (cached) {
            if (messageGuid) insightCache.saveMplInsight(messageGuid, cached.insight);
            return res.json({ insight: cached.insight, cached: true, attachments });
        }

        // 3. Call LLM
        const insight = await llmService.getMplFailureInsight(errorMessage, { iflowName, status, attachmentContext });

        // 4. Store in insight cache and on the MPL record
        insightCache.set(cacheText, iflowName, insight, llmService.getConfiguredLlmInfo().model);
        if (messageGuid) insightCache.saveMplInsight(messageGuid, insight);

        res.json({ insight, cached: false, attachments });
    } catch (err) {
        sendError(res, 502, '[LLM] mpl-insight error:', err, 'Failed to generate insight');
    }
});

// ── Cache stats (debug) ─────────────────────────
app.get('/api/cache/stats', (_req, res) => {
    res.json(insightCache.stats());
});

// ── Extract URLs & sap-client from parameters (deterministic, no LLM) ──
app.post('/api/extract-urls', (req, res) => {
    try {
        const { parameters } = req.body;
        if (!parameters || !parameters.length) {
            return res.json({ urls: [], sapClient: '' });
        }
        const result = llmService.extractURLsAndClient(parameters);
        res.json(result);
    } catch (err) {
        sendError(res, 500, 'extract-urls error:', err, 'Failed to extract URLs');
    }
});

app.post('/api/performance', async (req, res) => {
    if (!DEBUG_MODE) {
        return res.status(204).end();
    }

    try {
        await performanceLogger.logClientMetrics(req.body || {});
        res.status(204).end();
    } catch (err) {
        sendError(res, 500, '[performance] client metrics error:', err, 'Failed to log metrics');
    }
});

// ═════════════════════════════════════════════════
// Individual artifact endpoints (still available)
// ═════════════════════════════════════════════════

app.get('/api/:env/iflow/:iflowId', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.getIntegrationFlowById(req.env, req.params.iflowId);
        res.json(data);
    } catch (err) {
        sendError(res, 502, `[${req.env}] iflow error:`, err, 'Failed to fetch iFlow');
    }
});

app.get('/api/:env/runtime/:artifactId', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.getRuntimeArtifact(req.env, req.params.artifactId);
        res.json(data);
    } catch (err) {
        sendError(res, 502, `[${req.env}] runtime error:`, err, 'Failed to fetch runtime artifact');
    }
});

app.get('/api/:env/configurations/:artifactId', validateEnv, async (req, res) => {
    try {
        const data = await cpiApi.getConfigurations(req.env, req.params.artifactId);
        res.json(data);
    } catch (err) {
        sendError(res, 502, `[${req.env}] configurations error:`, err, 'Failed to fetch configurations');
    }
});

app.get('/api/:env/mpls/:iflowId', validateEnv, async (req, res) => {
    try {
        const top = parseInt(req.query.top) || 20;
        const status = req.query.status || null;
        const range = readDateRange(req.query);
        if (range.error) return res.status(400).json({ error: range.error });
        const data = await cpiApi.getMessageProcessingLogs(req.env, req.params.iflowId, { top, status, dateFrom: range.dateFrom, dateTo: range.dateTo });
        insightCache.saveMpls(req.env, data);
        res.json(data);
    } catch (err) {
        sendError(res, 502, `[${req.env}] mpls error:`, err, 'Failed to fetch message processing logs');
    }
});

// ── Fallback: SPA routing ───────────────────────
// index.html is read once at startup and served from memory, so this
// catch-all never touches the filesystem per request.
const INDEX_HTML = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
app.get('*', (_req, res) => {
    res.type('html').send(INDEX_HTML);
});

const bootstrapStartedAt = process.hrtime.bigint();

function start() {
    return loadDocsFromUrl().then(() => {
        if (DEBUG_MODE) {
            const durationMs = Number(process.hrtime.bigint() - bootstrapStartedAt) / 1_000_000;
            void performanceLogger.logEvent('startup-docs-load', {
                durationMs: Number(durationMs.toFixed(2)),
                docsRows: csvRows.length
            });
        }
        return app.listen(PORT, () => {
            if (DEBUG_MODE) {
                void performanceLogger.logEvent('startup-server-listening', {
                    port: PORT,
                    logFilePath: performanceLogger.getLogFilePath()
                });
            }
            console.log(`\n  🚀  CPI Interface Summary running at  http://localhost:${PORT}\n`);
        });
    });
}

if (require.main === module) {
    start();
}

module.exports = { app, start, loadDocsFromUrl };
