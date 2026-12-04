/**
 * api.js – Frontend API service layer
 *
 * All fetch calls to the backend proxy live here.
 * Supports: package listing, MID resolution, MPL details, LLM insights.
 */

const Api = (() => {
    const BASE = '';

    async function request(url, options = {}) {
        const res = await fetch(`${BASE}${url}`, options);
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `HTTP ${res.status}`);
        }
        return res.json();
    }

    function post(url, body) {
        return request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    }

    return {
        // ── App capabilities ───────────────────
        getHealth() { return request('/api/health'); },
        logPerformance(payload) { return post('/api/performance', payload); },

        // ── Environment ─────────────────────────
        getEnvironments() { return request('/api/environments'); },

        // ── Package directory (CSV) ─────────────
        /** List all known packages and whether docs metadata is available */
        getPackageDirectory() { return request('/api/packages'); },

        /** Resolve a MID to a package name */
        resolveMid(mid) { return request(`/api/resolve-mid/${encodeURIComponent(mid)}`); },

        /** Get CSV metadata (docs link, MIDs, JIRA) for a package */
        getPackageMeta(packageName) { return request(`/api/package-meta/${encodeURIComponent(packageName)}`); },

        // ── CPI packages from environment ───────
        /** List all packages from a CPI environment (with id + name) */
        listEnvPackages(env) { return request(`/api/${encodeURIComponent(env)}/packages`); },

        /**
         * Resolve a package name (or id) to { packageId, packageName }
         * on a specific CPI environment.
         */
        resolvePackageId(env, nameOrId) {
            return request(`/api/${encodeURIComponent(env)}/resolve-package/${encodeURIComponent(nameOrId)}`);
        },

        /** Get package metadata */
        getPackage(env, packageId) {
            return request(`/api/${encodeURIComponent(env)}/package/${encodeURIComponent(packageId)}`);
        },

        /** Consolidated summary (all iFlows + runtime + configs + MPLs) */
        getPackageSummary(env, packageId, { top = 20, status = '', dateFrom = '', dateTo = '' } = {}) {
            const params = new URLSearchParams();
            if (top) params.set('top', top);
            if (status) params.set('status', status);
            if (dateFrom) params.set('dateFrom', dateFrom);
            if (dateTo) params.set('dateTo', dateTo);
            return request(`/api/${encodeURIComponent(env)}/package/${encodeURIComponent(packageId)}/summary?${params}`);
        },

        /** Lightweight health summary used on the environment selector */
        getPackageHealthSummary(env, packageName, { top = 20, dateFrom = '' } = {}) {
            const params = new URLSearchParams();
            if (top) params.set('top', top);
            if (dateFrom) params.set('dateFrom', dateFrom);
            return request(`/api/${encodeURIComponent(env)}/package-health/${encodeURIComponent(packageName)}?${params}`);
        },

        // ── MPL detail ──────────────────────────
        /** Get full MPL detail: error info + custom headers + run steps */
        getMplDetail(env, messageGuid, iflowName) {
            const params = iflowName ? `?iflow=${encodeURIComponent(iflowName)}` : '';
            return request(`/api/${encodeURIComponent(env)}/mpl-detail/${encodeURIComponent(messageGuid)}${params}`);
        },

        // ── LLM ─────────────────────────────────
        /** AI insight on a failed MPL */
        /** env + messageGuid let the server mine the MPL attachments for extra context */
        getMplInsight({ errorMessage, iflowName, status, messageGuid, env }) {
            return post('/api/llm/mpl-insight', { errorMessage, iflowName, status, messageGuid, env });
        },

        // ── Deterministic extraction ────────────
        /** Extract URLs and sap-client from external parameters (no LLM) */
        extractURLs(parameters) {
            return post('/api/extract-urls', { parameters });
        },

        // ── ALL-environments aggregation ─────────
        /**
         * Resolve + fetch summaries for all given environments in parallel.
         * Returns { DEV: { data, error }, TEST: { data, error }, ... }
         */
        async getAllSummaries(envIds, packageName, opts = {}) {
            const results = await Promise.allSettled(
                envIds.map(async env => {
                    const { packageId } = await Api.resolvePackageId(env, packageName);
                    return Api.getPackageSummary(env, packageId, opts);
                })
            );
            const out = {};
            envIds.forEach((env, i) => {
                const r = results[i];
                out[env] = {
                    data: r.status === 'fulfilled' ? r.value : [],
                    error: r.status === 'rejected' ? r.reason.message : null
                };
            });
            return out;
        },

        async getAllHealthSummaries(envIds, packageName, opts = {}) {
            const results = await Promise.allSettled(
                envIds.map(async env => Api.getPackageHealthSummary(env, packageName, opts))
            );
            const out = {};
            envIds.forEach((env, i) => {
                const result = results[i];
                out[env] = {
                    data: null,
                    summary: result.status === 'fulfilled' ? result.value.summary : null,
                    error: result.status === 'rejected' ? result.reason.message : null
                };
            });
            return out;
        },

        // ── Individual artifacts (secondary) ────
        getIflow(env, iflowId) { return request(`/api/${encodeURIComponent(env)}/iflow/${encodeURIComponent(iflowId)}`); },
        getRuntime(env, id) { return request(`/api/${encodeURIComponent(env)}/runtime/${encodeURIComponent(id)}`); },
        getConfigurations(env, id) { return request(`/api/${encodeURIComponent(env)}/configurations/${encodeURIComponent(id)}`); },
        getMPLs(env, iflowId, { top = 20, status = '' } = {}) {
            const p = new URLSearchParams();
            if (top) p.set('top', top);
            if (status) p.set('status', status);
            return request(`/api/${encodeURIComponent(env)}/mpls/${encodeURIComponent(iflowId)}?${p}`);
        }
    };
})();
