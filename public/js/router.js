/**
 * router.js – Lightweight query-parameter router
 *
 * URL scheme (package-first):
 *   ?package=<id>                              → environment selector
 *   ?package=<id>&env=<ENV>                    → dashboard overview
 *   ?package=<id>&env=<ENV>&section=<sec>      → specific section
 *   ?mid=<MID-xxx>                             → resolve MID behind the scenes, keep MID in URL
 *   (no params)                                → package directory listing
 *
 * Filter params (for section=mpls):
 *   &status=<STATUS>        → server-side status filter
 *   &message=<guid>         → client-side MPL ID filter
 *   &messagetype=<val>      → client-side SAP_MessageType filter
 *   &filter_<name>=<val>    → client-side configured custom-header filters
 *   &mplid=<guid>           → client-side MPL ID filter (alias)
 *   &timerange=<val>        → client-side + server-side time range filter (5m|1h|1d|1w|1M|custom)
 *   &from=<ISO>&to=<ISO>    → custom range bounds (only used when timerange=custom)
 *
 * Sections: overview | mpls | configurations | urls
 */

const Router = (() => {
    const listeners = [];
    const MPL_FILTER_PARAM_PREFIX = 'filter_';

    function slugifyFilterName(name) {
        return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    }

    /** Parse current URL search params into a route object */
    function parse() {
        const params = new URLSearchParams(window.location.search);
        // Keys come from the URL: use a prototype-less object and only accept
        // slug-shaped names (see slugifyFilterName), so "__proto__" & co. can't
        // be written.
        const additionalFilters = Object.create(null);
        params.forEach((value, key) => {
            if (!key.startsWith(MPL_FILTER_PARAM_PREFIX) || !value) return;
            const filterName = key.slice(MPL_FILTER_PARAM_PREFIX.length);
            if (!/^[a-z0-9]+$/.test(filterName)) return;
            Object.defineProperty(additionalFilters, filterName, { value, enumerable: true, writable: true, configurable: true });
        });
        if (!additionalFilters.idtech && params.get('idtech')) {
            additionalFilters.idtech = params.get('idtech');
        }
        if (!additionalFilters.idbusiness && params.get('idbusiness')) {
            additionalFilters.idbusiness = params.get('idbusiness');
        }

        return {
            package: params.get('package') || '',
            mid: params.get('mid') || '',
            env: (params.get('env') || '').toUpperCase(),
            section: params.get('section') || '',
            // MPL filter params
            status: (params.get('status') || '').toUpperCase(),
            message: params.get('message') || '',
            messagetype: params.get('messagetype') || '',
            mplid: params.get('mplid') || '',
            timerange: params.get('timerange') || '',
            from: params.get('from') || '',
            to: params.get('to') || '',
            additionalFilters
        };
    }

    /** Build a URL string from route parts */
    function buildUrl({ package: pkg, mid, env, section, status, message, messagetype, mplid, timerange, from, to, additionalFilters = {} } = {}) {
        const params = new URLSearchParams();
        if (mid) params.set('mid', mid);
        else if (pkg) params.set('package', pkg);
        if (env) params.set('env', env);
        if (section) params.set('section', section);
        if (status) params.set('status', status);
        if (message) params.set('message', message);
        if (messagetype) params.set('messagetype', messagetype);
        if (mplid) params.set('mplid', mplid);
        if (timerange) params.set('timerange', timerange);
        if (timerange === 'custom') {
            if (from) params.set('from', from);
            if (to) params.set('to', to);
        }
        Object.entries(additionalFilters).forEach(([name, value]) => {
            if (value) params.set(`${MPL_FILTER_PARAM_PREFIX}${slugifyFilterName(name)}`, value);
        });
        const qs = params.toString();
        return qs ? `?${qs}` : window.location.pathname;
    }

    /** Navigate programmatically (without triggering route change) */
    function navigate({ package: pkg, mid, env, section, status, message, messagetype, mplid, timerange, from, to, additionalFilters } = {}) {
        const url = buildUrl({ package: pkg, mid, env, section, status, message, messagetype, mplid, timerange, from, to, additionalFilters });
        window.history.pushState({}, '', url);
        emit();
    }

    /** Update only the URL (no route-change emit) – for filter syncing */
    function replaceFilters({ status, message, messagetype, mplid, timerange, from, to, additionalFilters } = {}) {
        const current = parse();
        const url = buildUrl({
            package: current.package,
            mid: current.mid,
            env: current.env,
            section: current.section,
            status,
            message,
            messagetype,
            mplid,
            timerange,
            // Callers that don't know about the custom range keep the current one.
            from: from !== undefined ? from : current.from,
            to: to !== undefined ? to : current.to,
            additionalFilters: additionalFilters || current.additionalFilters
        });
        window.history.replaceState({}, '', url);
    }

    /** Register a route-change listener */
    function onRouteChange(fn) {
        listeners.push(fn);
    }

    /** Emit current route to all listeners */
    function emit() {
        const route = parse();
        listeners.forEach(fn => fn(route));
    }

    // Listen for back/forward navigation
    window.addEventListener('popstate', () => emit());

    return { parse, buildUrl, navigate, replaceFilters, onRouteChange, emit, slugifyFilterName };
})();
