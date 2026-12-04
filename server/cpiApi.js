/**
 * SAP CPI API Client
 *
 * Handles OAuth2 client-credentials flow and calls the SAP CPI OData APIs:
 *   – Integration Content API  (design-time / configurations / packages)
 *   – Message Processing Log API (runtime monitoring)
 *
 * The primary entry point is a **package** (interface), which contains
 * one or more integration flows (MAIN, publish, subscribe, etc.).
 */

const axios = require('axios');
const { logSafe } = require('./logSafe');

// ── Token cache per environment ─────────────────
const tokenCache = new Map();  // ENV -> { token, expiresAt }
const packageListCache = new Map();
const packageResolveCache = new Map();
const packageSummaryCache = new Map();

const PACKAGE_LIST_TTL_MS = 5 * 60 * 1000;
const PACKAGE_RESOLVE_TTL_MS = 10 * 60 * 1000;
const PACKAGE_SUMMARY_TTL_MS = 2 * 60 * 1000;
const SUMMARY_CACHE_BUCKET_MS = 5 * 60 * 1000;
const SUMMARY_CONCURRENCY = Math.max(1, parseInt(process.env.SUMMARY_CONCURRENCY || '3', 10) || 3);

function cloneValue(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

function getCacheEntry(cache, key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        cache.delete(key);
        return null;
    }
    return entry.value;
}

function setCacheEntry(cache, key, value, ttlMs) {
    cache.set(key, {
        value,
        expiresAt: Date.now() + ttlMs
    });
    return value;
}

async function asyncMapLimit(items, limit, mapper) {
    const results = new Array(items.length);
    let currentIndex = 0;

    const workers = new Array(Math.min(limit, items.length)).fill(null).map(async () => {
        while (true) {
            const index = currentIndex;
            currentIndex += 1;
            if (index >= items.length) break;
            results[index] = await mapper(items[index], index);
        }
    });

    await Promise.all(workers);
    return results;
}

function normalizeDateKey(dateFrom) {
    if (!dateFrom) return 'all';
    const ms = new Date(dateFrom).getTime();
    if (!Number.isFinite(ms)) return String(dateFrom);
    return `bucket:${Math.floor(ms / SUMMARY_CACHE_BUCKET_MS)}`;
}

function buildSummaryCacheKey(env, packageId, options = {}) {
    return JSON.stringify({
        env,
        packageId,
        mode: options.mode || 'summary',
        mplTop: options.mplTop || 20,
        mplStatus: options.mplStatus || '',
        // A custom range (dateTo set) is keyed exactly; rolling ranges are bucketed.
        mplDateFrom: options.mplDateTo ? String(options.mplDateFrom || '') : normalizeDateKey(options.mplDateFrom),
        mplDateTo: options.mplDateTo ? String(options.mplDateTo) : '',
        includeConfigurations: options.includeConfigurations !== false
    });
}

function buildPackageHealthSummary(iflows) {
    const counts = { COMPLETED: 0, FAILED: 0, PROCESSING: 0, OTHER: 0 };
    let runtimeIssues = 0;
    let mplIssues = 0;
    let lastLogStart = '';

    (iflows || []).forEach(iflow => {
        if (iflow.runtimeError) runtimeIssues += 1;
        if (iflow.mplError) mplIssues += 1;

        (iflow.mpls || []).forEach(mpl => {
            const status = (mpl.status || '').toUpperCase();
            if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
            else counts.OTHER += 1;
            if (!lastLogStart || parseDateValue(mpl.logStart) > parseDateValue(lastLogStart)) {
                lastLogStart = mpl.logStart;
            }
        });
    });

    const totalMessages = counts.COMPLETED + counts.FAILED + counts.PROCESSING + counts.OTHER;
    let level = 'healthy';
    let label = 'Healthy';
    let reason = 'Recent MPL activity shows no failed or processing messages.';

    if ((iflows || []).length === 0) {
        level = 'warning';
        label = 'No Artifacts';
        reason = 'The package resolved, but no integration artifacts were returned.';
    } else if (counts.FAILED > 0) {
        level = 'critical';
        label = 'Failures';
        reason = `${counts.FAILED} failed message${counts.FAILED === 1 ? '' : 's'} detected in the current summary.`;
    } else if (counts.PROCESSING > 0) {
        level = 'warning';
        label = 'Processing';
        reason = `${counts.PROCESSING} message${counts.PROCESSING === 1 ? '' : 's'} still processing.`;
    } else if (runtimeIssues || mplIssues) {
        level = 'warning';
        label = 'Partial Data';
        reason = 'Some runtime or message data could not be loaded cleanly.';
    } else if (totalMessages === 0) {
        level = 'warning';
        label = 'No Traffic';
        reason = 'No MPL records were returned for the current package summary.';
    }

    return {
        level,
        label,
        reason,
        counts,
        totalMessages,
        totalArtifacts: (iflows || []).length,
        lastLogStart,
        runtimeIssues,
        configIssues: 0,
        mplIssues
    };
}

function parseDateValue(raw) {
    if (!raw) return 0;
    const match = String(raw).match(/Date\((\d+)\)/);
    if (match) return parseInt(match[1], 10);
    const parsed = new Date(raw).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
}

async function enrichPackageIflows(env, iflows, {
    includeConfigurations = true,
    mplTop = 20,
    mplStatus = null,
    mplDateFrom = null,
    mplDateTo = null
} = {}) {
    return asyncMapLimit(iflows, SUMMARY_CONCURRENCY, async (iflow) => {
        const runtimePromise = getRuntimeArtifact(env, iflow.id);
        const configPromise = includeConfigurations
            ? getConfigurations(env, iflow.id)
            : Promise.resolve([]);
        const mplPromise = getMessageProcessingLogs(env, iflow.id, {
            top: mplTop,
            status: mplStatus,
            dateFrom: mplDateFrom,
            dateTo: mplDateTo
        });

        const [runtime, configurations, mpls] = await Promise.allSettled([
            runtimePromise,
            configPromise,
            mplPromise
        ]);

        return {
            ...iflow,
            runtime: runtime.status === 'fulfilled' ? runtime.value : null,
            runtimeError: runtime.status === 'rejected' ? runtime.reason.message : null,
            configurations: configurations.status === 'fulfilled' ? configurations.value : [],
            configError: includeConfigurations && configurations.status === 'rejected' ? configurations.reason.message : null,
            mpls: mpls.status === 'fulfilled' ? mpls.value : [],
            mplError: mpls.status === 'rejected' ? mpls.reason.message : null
        };
    });
}

/**
 * Return environment config from process.env
 */
function envConfig(env) {
    const host = process.env[`${env}_CPI_HOST`];
    const tokenUrl = process.env[`${env}_TOKEN_URL`];
    const clientId = process.env[`${env}_CLIENT_ID`];
    const clientSecret = process.env[`${env}_CLIENT_SECRET`];

    if (!host || !tokenUrl || !clientId || !clientSecret) {
        throw new Error(`Environment ${env} is not fully configured. Check .env file.`);
    }
    return { host, tokenUrl, clientId, clientSecret };
}

/**
 * Obtain an OAuth2 access token (client credentials).
 * Caches tokens until 60 s before expiry.
 */
async function getToken(env) {
    const cached = tokenCache.get(env);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.token;
    }

    const { tokenUrl, clientId, clientSecret } = envConfig(env);

    const res = await axios.post(tokenUrl, 'grant_type=client_credentials', {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        auth: { username: clientId, password: clientSecret }
    });

    const token = res.data.access_token;
    const expiresIn = (res.data.expires_in || 3600) * 1000;
    tokenCache.set(env, { token, expiresAt: Date.now() + expiresIn - 60000 });
    return token;
}

/**
 * Authenticated GET against a CPI tenant.
 */
async function cpiGet(env, path, params = {}) {
    const { host } = envConfig(env);
    const token = await getToken(env);
    const url = `${host}${path}`;

    const res = await axios.get(url, {
        params,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
        }
    });
    return res.data;
}

// ═══════════════════════════════════════════════════
// Package-level API methods
// ═══════════════════════════════════════════════════

/**
 * Get package metadata.
 */
async function getPackage(env, packageId) {
    const data = await cpiGet(env, `/api/v1/IntegrationPackages('${encodeURIComponent(packageId)}')`);
    return data.d || data;
}

/**
 * Get all integration flows (artifacts) inside a package.
 * Returns an array of design-time artifact metadata.
 */
async function getPackageIflows(env, packageId) {
    const data = await cpiGet(env, `/api/v1/IntegrationPackages('${encodeURIComponent(packageId)}')/IntegrationDesigntimeArtifacts`);
    const results = (data.d && data.d.results) || data.results || [];
    return results.map(a => ({
        id: a.Id,
        name: a.Name,
        description: a.Description || '',
        version: a.Version,
        packageId: a.PackageId
    }));
}

/**
 * Consolidated summary: for each iFlow in a package, fetch runtime +
 * configurations + MPLs in parallel, then return a single object.
 */
async function getPackageSummary(env, packageId, { mplTop = 20, mplStatus = null, mplDateFrom = null, mplDateTo = null } = {}) {
    const cacheKey = buildSummaryCacheKey(env, packageId, {
        mode: 'summary',
        mplTop,
        mplStatus,
        mplDateFrom,
        mplDateTo,
        includeConfigurations: true
    });
    const cached = getCacheEntry(packageSummaryCache, cacheKey);
    if (cached) {
        return cloneValue(cached);
    }

    const iflows = await getPackageIflows(env, packageId);
    const enriched = await enrichPackageIflows(env, iflows, {
        includeConfigurations: true,
        mplTop,
        mplStatus,
        mplDateFrom,
        mplDateTo
    });

    setCacheEntry(packageSummaryCache, cacheKey, enriched, PACKAGE_SUMMARY_TTL_MS);
    return cloneValue(enriched);
}

async function getPackageHealthSummary(env, packageId, { mplTop = 20, mplDateFrom = null } = {}) {
    const cacheKey = buildSummaryCacheKey(env, packageId, {
        mode: 'health',
        mplTop,
        mplDateFrom,
        includeConfigurations: false
    });
    const cached = getCacheEntry(packageSummaryCache, cacheKey);
    if (cached) {
        return cloneValue(cached);
    }

    const iflows = await getPackageIflows(env, packageId);
    const enriched = await enrichPackageIflows(env, iflows, {
        includeConfigurations: false,
        mplTop,
        mplDateFrom
    });
    const summary = buildPackageHealthSummary(enriched);

    setCacheEntry(packageSummaryCache, cacheKey, summary, PACKAGE_SUMMARY_TTL_MS);
    return cloneValue(summary);
}

// ═══════════════════════════════════════════════════
// Individual artifact API methods (still useful)
// ═══════════════════════════════════════════════════

/**
 * Get design-time Integration Flow metadata.
 */
async function getIntegrationFlowById(env, iflowId) {
    const data = await cpiGet(env, `/api/v1/IntegrationDesigntimeArtifacts(Id='${encodeURIComponent(iflowId)}',Version='active')`);
    return data.d || data;
}

/**
 * Get runtime artifact status (deployed iflow).
 */
async function getRuntimeArtifact(env, artifactId) {
    const data = await cpiGet(env, `/api/v1/IntegrationRuntimeArtifacts('${encodeURIComponent(artifactId)}')`);
    return data.d || data;
}

/**
 * Get external parameters (Configurations) of a deployed runtime artifact.
 */
async function getConfigurations(env, artifactId) {
    const data = await cpiGet(env, `/api/v1/IntegrationDesigntimeArtifacts(Id='${encodeURIComponent(artifactId)}',Version='active')/Configurations`);
    const results = (data.d && data.d.results) || data.results || [];
    return results;
}

/**
 * Get Message Processing Logs for a given integration flow.
 */
/**
 * Convert any parseable date to an OData v2 datetime literal body
 * ('YYYY-MM-DDTHH:MM:SS', UTC, no suffix). Throws on invalid input so a
 * user-supplied value can never be spliced into a $filter unparsed.
 */
function toODataDateTime(value) {
    const ms = new Date(value).getTime();
    if (!Number.isFinite(ms)) {
        const err = new Error(`Invalid date: ${String(value).slice(0, 40)}`);
        err.statusCode = 400;
        throw err;
    }
    return new Date(ms).toISOString().slice(0, 19);
}

/** Quote a value as an OData string literal (single quotes doubled). */
function odataString(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

async function getMessageProcessingLogs(env, iflowId, { top = 20, status = null, dateFrom = null, dateTo = null } = {}) {
    let filter = `IntegrationFlowName eq ${odataString(iflowId)}`;
    if (status) {
        filter += ` and Status eq ${odataString(String(status).toUpperCase())}`;
    }
    // Both bounds apply to LogStart: "messages that started inside the range".
    if (dateFrom) {
        filter += ` and LogStart ge datetime'${toODataDateTime(dateFrom)}'`;
    }
    if (dateTo) {
        filter += ` and LogStart le datetime'${toODataDateTime(dateTo)}'`;
    }

    const data = await cpiGet(env, '/api/v1/MessageProcessingLogs', {
        $filter: filter,
        $orderby: 'LogStart desc',
        $top: top,
        $expand: 'CustomHeaderProperties',
        $format: 'json'
    });

    const results = (data.d && data.d.results) || data.results || [];
    return results.map(mpl => {
        // Parse expanded custom headers into a simple object
        const chpRaw = (mpl.CustomHeaderProperties && mpl.CustomHeaderProperties.results) || [];
        const customHeaders = {};
        chpRaw.forEach(h => { customHeaders[h.Name] = h.Value; });

        return {
            messageGuid: mpl.MessageGuid,
            correlationId: mpl.CorrelationId,
            status: mpl.Status,
            logLevel: mpl.LogLevel,
            logStart: mpl.LogStart,
            logEnd: mpl.LogEnd,
            sender: mpl.Sender,
            receiver: mpl.Receiver,
            integrationFlowName: mpl.IntegrationFlowName,
            integrationArtifact: mpl.IntegrationArtifact,
            applicationMessageId: mpl.ApplicationMessageId,
            applicationMessageType: mpl.ApplicationMessageType,
            customHeaders
        };
    });
}

/**
 * Get error information for a specific message.
 */
async function getMessageErrorInfo(env, messageGuid) {
    try {
        const data = await cpiGet(env, `/api/v1/MessageProcessingLogs('${encodeURIComponent(messageGuid)}')/ErrorInformation`);
        console.log('[%s] ErrorInformation raw response for %s: %s', logSafe(env), logSafe(messageGuid), logSafe(JSON.stringify(data).substring(0, 500)));
        const d = data.d || data;
        // CPI may return the error text in various fields
        const message = d.Message || d.message || '';
        if (message) return { message };

        // Fallback: try fetching the $value stream (CPI ErrorInformation is a media resource)
        console.log('[%s] ErrorInformation.Message was empty, trying $value endpoint…', logSafe(env));
        const { host } = envConfig(env);
        const token = await getToken(env);
        const valRes = await axios.get(
            `${host}/api/v1/MessageProcessingLogs('${encodeURIComponent(messageGuid)}')/ErrorInformation/$value`,
            { headers: { Authorization: `Bearer ${token}`, Accept: 'text/plain' }, timeout: 30000 }
        );
        const valText = typeof valRes.data === 'string' ? valRes.data : JSON.stringify(valRes.data);
        console.log('[%s] ErrorInformation $value (%d chars): %s', logSafe(env), valText.length, logSafe(valText.substring(0, 300)));
        return { message: valText || '' };
    } catch (err) {
        console.error('[%s] ErrorInformation request failed for %s: %s', logSafe(env), logSafe(messageGuid), logSafe(err.message));
        return { message: '' };
    }
}

/**
 * Get custom header properties for a specific message.
 */
async function getCustomHeaderProperties(env, messageGuid) {
    try {
        const data = await cpiGet(env, `/api/v1/MessageProcessingLogs('${encodeURIComponent(messageGuid)}')/CustomHeaderProperties`);
        const results = (data.d && data.d.results) || data.results || [];
        return results.map(h => ({
            name: h.Name || '',
            value: h.Value || ''
        }));
    } catch {
        return [];
    }
}

/**
 * Get message store entries (run steps) — the log text for a message.
 */
/**
 * List the attachments of an MPL (metadata only).
 * Returns [{ id, name, contentType, size }].
 */
async function getMessageAttachments(env, messageGuid) {
    const data = await cpiGet(env, `/api/v1/MessageProcessingLogs('${encodeURIComponent(messageGuid)}')/Attachments`, { $format: 'json' });
    const results = (data.d && data.d.results) || data.results || [];
    return results
        .map(a => ({
            id: a.Id || '',
            name: a.Name || '',
            contentType: a.ContentType || '',
            size: Number(a.PayloadSize) || 0
        }))
        .filter(a => a.id);
}

/**
 * Fetch one attachment's raw content as a UTF-8 string.
 * Server-side only: callers must never forward this to the browser or logs.
 * Rejects (axios maxContentLength) if the body exceeds maxBytes.
 */
async function getMessageAttachmentContent(env, attachmentId, { maxBytes = 1024 * 1024 } = {}) {
    const { host } = envConfig(env);
    const token = await getToken(env);
    const res = await axios.get(
        `${host}/api/v1/MessageProcessingLogAttachments('${encodeURIComponent(attachmentId)}')/$value`,
        {
            headers: { Authorization: `Bearer ${token}` },
            responseType: 'arraybuffer',
            maxContentLength: maxBytes,
            timeout: 30000
        }
    );
    return Buffer.from(res.data).toString('utf8');
}

async function getMessageStoreEntries(env, messageGuid) {
    try {
        const data = await cpiGet(env, `/api/v1/MessageProcessingLogs('${encodeURIComponent(messageGuid)}')/Runs`);
        const runs = (data.d && data.d.results) || data.results || [];
        const allSteps = [];
        for (const run of runs) {
            const runId = run.Id || run.id;
            if (!runId) continue;
            try {
                const stepData = await cpiGet(env, `/api/v1/MessageProcessingLogRuns('${encodeURIComponent(runId)}')/RunSteps`);
                const steps = (stepData.d && stepData.d.results) || stepData.results || [];
                steps.forEach(s => allSteps.push({
                    phase: s.StepPhase || '',
                    status: s.StepStatus || '',
                    startTime: s.StepStart || '',
                    endTime: s.StepStop || '',
                    modelStepId: s.ModelStepId || '',
                    error: s.Error || ''
                }));
            } catch { /* skip */ }
        }
        return allSteps;
    } catch {
        return [];
    }
}

/**
 * Full detail for a single MPL: error info + custom headers + run steps
 */
async function getMessageDetail(env, messageGuid) {
    const [errorInfo, customHeaders, runSteps] = await Promise.allSettled([
        getMessageErrorInfo(env, messageGuid),
        getCustomHeaderProperties(env, messageGuid),
        getMessageStoreEntries(env, messageGuid)
    ]);
    return {
        errorInfo: errorInfo.status === 'fulfilled' ? errorInfo.value : { message: '' },
        customHeaders: customHeaders.status === 'fulfilled' ? customHeaders.value : [],
        runSteps: runSteps.status === 'fulfilled' ? runSteps.value : []
    };
}

// ═══════════════════════════════════════════════════
// Package listing & name ↔ id resolution
// ═══════════════════════════════════════════════════

/**
 * List all packages on a given environment.
 * Returns array of { id, name, description, version, vendor }.
 * NOTE: CPI Package Id (technical key) often differs from Package Name.
 */
async function listAllPackages(env) {
    const cached = getCacheEntry(packageListCache, env);
    if (cached) {
        return cloneValue(cached);
    }

    const allPackages = [];
    let skip = 0;
    const top = 100;
    let hasMore = true;
    while (hasMore) {
        const data = await cpiGet(env, '/api/v1/IntegrationPackages', {
            $top: top,
            $skip: skip,
            $format: 'json'
        });
        const results = (data.d && data.d.results) || data.results || [];
        results.forEach(p => allPackages.push({
            id: p.Id,
            name: p.Name || p.Id,
            shortText: p.ShortText || '',
            description: p.Description || '',
            version: p.Version || '',
            vendor: p.Vendor || ''
        }));
        hasMore = results.length === top;
        skip += top;
    }
    setCacheEntry(packageListCache, env, allPackages, PACKAGE_LIST_TTL_MS);
    return cloneValue(allPackages);
}

/**
 * Resolve a package name (human-readable) to its technical CPI package Id.
 *
 * Strategy:
 *  1. Try fetching directly by the supplied identifier (it may already be the Id).
 *  2. If that fails, list all packages and find by Name match (case-insensitive).
 *
 * Returns { packageId, packageName } or throws if not found.
 */
async function resolvePackageId(env, nameOrId) {
    const cacheKey = `${env}:${String(nameOrId || '').toLowerCase()}`;
    const cached = getCacheEntry(packageResolveCache, cacheKey);
    if (cached) {
        if (cached.error) {
            throw new Error(cached.message);
        }
        return { ...cached };
    }

    // 1) Optimistic: try direct fetch (works if user supplied the technical Id)
    try {
        const pkg = await getPackage(env, nameOrId);
        const resolved = { packageId: pkg.Id || nameOrId, packageName: pkg.Name || pkg.Id || nameOrId };
        setCacheEntry(packageResolveCache, cacheKey, resolved, PACKAGE_RESOLVE_TTL_MS);
        return { ...resolved };
    } catch { /* not found by Id – try by Name */ }

    // 2) Search by Name in the full package list
    const allPkgs = await listAllPackages(env);
    const needle = nameOrId.toLowerCase();
    const match = allPkgs.find(p => (p.name || '').toLowerCase() === needle)
               || allPkgs.find(p => (p.id || '').toLowerCase() === needle);
    if (match) {
        const resolved = { packageId: match.id, packageName: match.name };
        setCacheEntry(packageResolveCache, cacheKey, resolved, PACKAGE_RESOLVE_TTL_MS);
        return { ...resolved };
    }

    const message = `Package "${nameOrId}" not found on ${env}.`;
    setCacheEntry(packageResolveCache, cacheKey, { error: true, message }, PACKAGE_RESOLVE_TTL_MS);
    throw new Error(message);
}

module.exports = {
    getPackage,
    getPackageIflows,
    getPackageSummary,
    getPackageHealthSummary,
    listAllPackages,
    resolvePackageId,
    getIntegrationFlowById,
    getRuntimeArtifact,
    getConfigurations,
    getMessageProcessingLogs,
    getMessageErrorInfo,
    getCustomHeaderProperties,
    getMessageStoreEntries,
    getMessageDetail,
    getMessageAttachments,
    getMessageAttachmentContent,
    toODataDateTime
};
