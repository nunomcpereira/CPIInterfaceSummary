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
 *   &idtech=<val>           → client-side IdTech filter
 *   &idbusiness=<val>       → client-side IdBusiness filter
 *   &mplid=<guid>           → client-side MPL ID filter (alias)
 *   &timerange=<val>        → client-side + server-side time range filter (5m|1h|1w|1M)
 *
 * Sections: overview | mpls | configurations | urls
 */

const Router = (() => {
    const listeners = [];

    /** Parse current URL search params into a route object */
    function parse() {
        const params = new URLSearchParams(window.location.search);
        return {
            package: params.get('package') || '',
            mid: params.get('mid') || '',
            env: (params.get('env') || '').toUpperCase(),
            section: params.get('section') || '',
            // MPL filter params
            status: (params.get('status') || '').toUpperCase(),
            message: params.get('message') || '',
            messagetype: params.get('messagetype') || '',
            idtech: params.get('idtech') || '',
            idbusiness: params.get('idbusiness') || '',
            mplid: params.get('mplid') || '',
            timerange: params.get('timerange') || ''
        };
    }

    /** Build a URL string from route parts */
    function buildUrl({ package: pkg, mid, env, section, status, message, messagetype, idtech, idbusiness, mplid, timerange } = {}) {
        const params = new URLSearchParams();
        if (mid) params.set('mid', mid);
        else if (pkg) params.set('package', pkg);
        if (env) params.set('env', env);
        if (section) params.set('section', section);
        if (status) params.set('status', status);
        if (message) params.set('message', message);
        if (messagetype) params.set('messagetype', messagetype);
        if (idtech) params.set('idtech', idtech);
        if (idbusiness) params.set('idbusiness', idbusiness);
        if (mplid) params.set('mplid', mplid);
        if (timerange) params.set('timerange', timerange);
        const qs = params.toString();
        return qs ? `?${qs}` : window.location.pathname;
    }

    /** Navigate programmatically (without triggering route change) */
    function navigate({ package: pkg, mid, env, section, status, message, messagetype, idtech, idbusiness, mplid, timerange } = {}) {
        const url = buildUrl({ package: pkg, mid, env, section, status, message, messagetype, idtech, idbusiness, mplid, timerange });
        window.history.pushState({}, '', url);
        emit();
    }

    /** Update only the URL (no route-change emit) – for filter syncing */
    function replaceFilters({ status, message, messagetype, idtech, idbusiness, mplid, timerange } = {}) {
        const current = parse();
        const url = buildUrl({
            package: current.package,
            mid: current.mid,
            env: current.env,
            section: current.section,
            status, message, messagetype, idtech, idbusiness, mplid, timerange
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

    return { parse, buildUrl, navigate, replaceFilters, onRouteChange, emit };
})();
