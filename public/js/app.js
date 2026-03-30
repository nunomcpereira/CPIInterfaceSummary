/**
 * app.js – Main application controller
 *
 * Package-first approach:
 *   - No params      → show package directory from CSV
 *   - ?mid=MID-xxx   → resolve MID to package name behind the scenes
 *   - ?package=X     → environment selector
 *   - ?package=X&env=Y           → dashboard overview
 *   - ?package=X&env=Y&section=Z → specific tab
 *
 * Filter params (for section=mpls):
 *   &status=<STATUS>        → server-side status filter
 *   &message=<guid>         → client-side MPL ID filter
 *   &messagetype=<val>      → client-side SAP_MessageType filter
 *   &filter_<name>=<val>    → client-side configured custom-header filters
 *   &mplid=<guid>           → client-side MPL ID filter (alias)
 */

const App = (() => {
    // ── DOM references ───────────────────────────
    const views = {
        welcome:      document.getElementById('view-welcome'),
        packages:     document.getElementById('view-packages'),
        loading:      document.getElementById('view-loading'),
        environments: document.getElementById('view-environments'),
        dashboard:    document.getElementById('view-dashboard'),
        error:        document.getElementById('view-error')
    };
    const searchInput   = document.getElementById('packageSearch');
    const btnSearch     = document.getElementById('btnSearch');
    const envTiles      = document.getElementById('envTiles');
    const envSubtitle   = document.getElementById('envSubtitle');
    const envHealthDashboard = document.getElementById('envHealthDashboard');
    const dashTitle     = document.getElementById('dashTitle');
    const dashMeta      = document.getElementById('dashMeta');
    const dashTabs      = document.getElementById('dashTabs');
    const dashContent   = document.getElementById('dashContent');
    const errorMsg      = document.getElementById('errorMessage');
    const pkgListContainer = document.getElementById('pkgListContainer');

    // ── State ────────────────────────────────────
    let state = {
        package: '',       // resolved package name used internally
        routeMid: '',      // stable external URL reference when navigation started from MID
        routePackage: '',  // stable external URL reference when navigation started from package
        packageId: '',     // resolved CPI technical Id
        packageName: '',   // resolved CPI display Name
        env: '',
        section: 'overview',
        environments: [],
        iflows: [],
        allEnvsData: {},   // { DEV: { data, error }, ... } for ALL mode
        urlInfo: null,
        allEnvUrlInfo: {},
        docsEnabled: true,
        mplAdditionalFilters: ['IdTech', 'IdBusiness', 'SAP_Receiver'],
        uiConfig: {
            showPackageOverviewHealth: true,
            showPackageEnvironmentOverviewHealth: true,
            showMplsSection: true,
            showConfigurationsSection: true,
            showUrlsSection: true
        },
        // Filter state (from URL)
        filters: {
            status: '',
            message: '',
            messagetype: '',
            additional: {},
            mplid: '',
            timerange: ''
        }
    };

    // Tracks which package is currently loaded in state.allEnvsData
    let allEnvsDataPackage = '';

    // ── View Management ──────────────────────────

    function applyDocsCapabilities() {
        searchInput.placeholder = state.docsEnabled ? 'Package ID or MID…' : 'Package ID…';
    }

    function normalizeAdditionalFilterState(values = {}) {
        const normalized = {};
        state.mplAdditionalFilters.forEach(name => {
            const key = Router.slugifyFilterName(name);
            normalized[key] = values[key] || '';
        });
        return normalized;
    }

    function getVisibleDashboardSections() {
        const sections = ['overview'];
        if (state.uiConfig.showMplsSection) sections.push('mpls');
        if (state.uiConfig.showConfigurationsSection) sections.push('configurations');
        if (state.uiConfig.showUrlsSection) sections.push('urls');
        return sections;
    }

    function normalizeDashboardSection(section) {
        return getVisibleDashboardSections().includes(section) ? section : 'overview';
    }

    function applyDashboardSectionVisibility() {
        const visibleSections = new Set(getVisibleDashboardSections());
        dashTabs.querySelectorAll('.tab').forEach(tab => {
            tab.style.display = visibleSections.has(tab.dataset.section) ? '' : 'none';
        });
    }

    async function loadCapabilities() {
        try {
            const health = await Api.getHealth();
            state.docsEnabled = !!health.docsEnabled;
            if (Array.isArray(health.mplAdditionalFilters)) {
                state.mplAdditionalFilters = health.mplAdditionalFilters;
            }
            if (health.uiConfig && typeof health.uiConfig === 'object') {
                state.uiConfig = {
                    ...state.uiConfig,
                    ...health.uiConfig
                };
            }
        } catch {
            state.docsEnabled = true;
        }
        state.filters.additional = normalizeAdditionalFilterState(state.filters.additional);
        applyDocsCapabilities();
        applyDashboardSectionVisibility();
    }

    function showView(name) {
        Object.entries(views).forEach(([key, el]) => {
            if (el) el.style.display = (key === name) ? '' : 'none';
            if (el) el.classList.toggle('active', key === name);
        });
    }

    function showLoading() { showView('loading'); }

    function showError(message) {
        errorMsg.textContent = message;
        showView('error');
    }

    function getRouteReference(overrides = {}) {
        const base = state.routeMid
            ? { mid: state.routeMid }
            : { package: state.routePackage || state.package };
        return { ...base, ...overrides };
    }

    // ── Route Handler ────────────────────────────

    async function handleRoute(route) {
        Components.renderBreadcrumb(route);

        if (route.mid || route.package) {
            searchInput.value = route.mid || route.package;
        }

        let resolvedPackage = route.package || '';

        // 1) MID resolution: ?mid=MID-xxx → resolve behind the scenes, keep ?mid=
        if (route.mid && !route.package) {
            showLoading();
            try {
                const res = await Api.resolveMid(route.mid);
                if (res.packageName) {
                    resolvedPackage = res.packageName;
                } else {
                    showError(`Could not resolve "${route.mid}" to a package. Verify the MID is correct or that DOCS_AND_TAGS_URL is configured.`);
                }
            } catch (err) {
                showError(`MID resolution failed: ${err.message}`);
            }
        }

        // 2) No package and no MID → show package directory
        if (!resolvedPackage) {
            await showPackageList();
            return;
        }

        state.routeMid = route.mid || '';
        state.routePackage = route.mid ? '' : (route.package || '');
        state.package = resolvedPackage;
        // Clear cached resolution if package changed
        if (state.packageId && state.packageName !== resolvedPackage && state.packageId !== resolvedPackage) {
            state.packageId = '';
            state.packageName = '';
        }

        // 3) Package but no env → show environment tiles
        if (!route.env) {
            await showEnvironmentSelector(resolvedPackage);
            return;
        }

        state.env = route.env;
        state.section = normalizeDashboardSection(route.section || 'overview');

        // Capture filter params from route
        state.filters = {
            status: route.status || '',
            message: route.message || '',
            messagetype: route.messagetype || '',
            additional: normalizeAdditionalFilterState(route.additionalFilters || {}),
            mplid: route.mplid || '',
            timerange: route.timerange || ''
        };

        // 4) Full dashboard
        await showDashboard(resolvedPackage, state.env, state.section);
    }

    // ── Package Directory (landing) ──────────────

    const PKG_CACHE_KEY = 'cpi_pkg_directory_v2';
    const PKG_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

    async function showPackageList() {
        // Try localStorage cache first (24 h TTL)
        try {
            const raw = localStorage.getItem(PKG_CACHE_KEY);
            if (raw) {
                const { packages, docsEnabled, timestamp } = JSON.parse(raw);
                if (Date.now() - timestamp < PKG_CACHE_TTL && packages.length > 0) {
                    state.docsEnabled = !!docsEnabled;
                    applyDocsCapabilities();
                    Components.renderPackageList(pkgListContainer, packages, {
                        docsEnabled: state.docsEnabled,
                        onSelect: (pkg) => Router.navigate({ package: pkg })
                    });
                    showView('packages');
                    return;
                }
            }
        } catch { /* ignore cache errors */ }

        showLoading();
        try {
            const response = await Api.getPackageDirectory();
            const packages = response.packages || [];
            state.docsEnabled = !!response.docsEnabled;
            applyDocsCapabilities();
            if (!packages.length) {
                showView('welcome');
                return;
            }
            try {
                localStorage.setItem(PKG_CACHE_KEY, JSON.stringify({
                    packages,
                    docsEnabled: state.docsEnabled,
                    timestamp: Date.now()
                }));
            } catch { /* ignore storage quota errors */ }
            Components.renderPackageList(pkgListContainer, packages, {
                docsEnabled: state.docsEnabled,
                onSelect: (pkg) => Router.navigate({ package: pkg })
            });
            showView('packages');
        } catch (err) {
            // Fallback: show welcome card if CSV not available
            console.warn('Package directory unavailable:', err.message);
            showView('welcome');
        }
    }

    // ── Environment Selector ─────────────────────

    async function showEnvironmentSelector(pkg) {
        showLoading();
        try {
            const [envs, meta] = await Promise.all([
                Api.getEnvironments(),
                Api.getPackageMeta(pkg).catch(() => null)
            ]);
            state.environments = envs;
            envSubtitle.textContent = `Interface Package: ${pkg}`;

            const configuredEnvIds = envs
                .filter(env => env.id !== 'ALL' && env.configured)
                .map(env => env.id);

            let envHealthData = {};
            if (configuredEnvIds.length) {
                envHealthData = await Api.getAllSummaries(configuredEnvIds, pkg, { top: 20 });
            }

            const envMidBadge = document.getElementById('envMidBadge');
            if (envMidBadge) {
                const mids = meta && meta.midReferences
                    ? [...new Set(meta.midReferences.split(',').map(s => s.trim()).filter(s => /^MID-\d+$/i.test(s)))].join(', ')
                    : '';
                envMidBadge.textContent = mids || '';
                envMidBadge.style.display = mids ? '' : 'none';
            }

            if (state.uiConfig.showPackageOverviewHealth) {
                envHealthDashboard.style.display = '';
                Components.renderEnvironmentHealthDashboard(envHealthDashboard, envs, envHealthData);
            } else {
                envHealthDashboard.innerHTML = '';
                envHealthDashboard.style.display = 'none';
            }
            Components.renderEnvironmentTiles(envTiles, envs, pkg, envHealthData, getRouteReference());
            showView('environments');
        } catch (err) {
            showError(`Failed to load environments: ${err.message}`);
        }
    }

    // ── Package meta (docs link + description) ───

    function escHtml(s) {
        return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    async function loadDashMeta(packageName, env, packageId) {
        const dashMidBadge = document.getElementById('dashMidBadge');
        try {
            const [meta, pkg] = await Promise.all([
                Api.getPackageMeta(packageName),
                env && packageId ? Api.getPackage(env, packageId).catch(() => null) : Promise.resolve(null)
            ]);

            const parts = [];

            // Description block: prefer ShortText, fall back to stripped Description
            const shortText = pkg && pkg.ShortText ? pkg.ShortText.trim() : '';
            const plainDesc = pkg && pkg.Description ? pkg.Description.replace(/<[^>]*>/g, '').trim() : '';
            const descLine = shortText || plainDesc;
            if (descLine) {
                parts.push(`<div style="font-size:0.92rem;color:var(--color-text-secondary);margin-bottom:8px">${escHtml(descLine)}</div>`);
                // If both are filled and different, show long description below
                if (shortText && plainDesc && plainDesc !== shortText) {
                    parts.push(`<div style="font-size:0.85rem;color:var(--color-text-secondary);margin-bottom:8px">${escHtml(plainDesc)}</div>`);
                }
            }

            // Docs link
            if (meta.qDocsLink) {
                parts.push(`<a href="${escHtml(meta.qDocsLink)}" target="_blank" rel="noopener noreferrer"
                    style="font-size:0.85rem;color:var(--color-accent);text-decoration:none;font-weight:500">
                    📄 View Technical Documentation</a>`);
            }

            if (parts.length) {
                dashMeta.innerHTML = parts.join('');
                dashMeta.style.display = '';
            } else {
                dashMeta.style.display = 'none';
            }

            if (dashMidBadge) {
                const mids = meta.midReferences
                    ? [...new Set(meta.midReferences.split(',').map(s => s.trim()).filter(s => /^MID-\d+$/i.test(s)))].join(', ')
                    : '';
                dashMidBadge.textContent = mids || '';
                dashMidBadge.style.display = mids ? '' : 'none';
            }
        } catch {
            dashMeta.style.display = 'none';
            if (dashMidBadge) dashMidBadge.style.display = 'none';
        }
    }

    // ── Dashboard ────────────────────────────────

    async function showDashboard(pkg, env, section) {
        applyDashboardSectionVisibility();
        const activeSection = normalizeDashboardSection(section || 'overview');

        if (env === 'ALL') {
            await showAllDashboard(pkg, activeSection);
            return;
        }

        showLoading();
        activateTab(activeSection);

        try {
            // Resolve the human-readable package name to the CPI technical Id
            // (if we already resolved for this package+env, skip)
            if (state.packageId && state.package === pkg && state.env === env) {
                // already resolved
            } else {
                const resolved = await Api.resolvePackageId(env, pkg);
                state.packageId = resolved.packageId;
                state.packageName = resolved.packageName;
            }

            dashTitle.textContent = `${state.packageName} — ${env}`;
            loadDashMeta(state.packageName, env, state.packageId);

            // Build API options: if we have a status filter from URL, pass it
            const apiOpts = { top: 20 };
            if (state.filters.status) {
                apiOpts.status = state.filters.status;
            }

            // Use the technical packageId for CPI API calls
            state.iflows = await Api.getPackageSummary(env, state.packageId, apiOpts);
            state.urlInfo = null;
            await renderSection(activeSection);
            showView('dashboard');
        } catch (err) {
            showError(`Failed to load data from ${env}: ${err.message}`);
        }
    }

    // ── ALL-environments dashboard ───────────────

    async function showAllDashboard(pkg, section) {
        showLoading();
        const activeSection = normalizeDashboardSection(section || 'overview');
        activateTab(activeSection);

        try {
            // Re-use cached data if same package
            if (allEnvsDataPackage !== pkg || Object.keys(state.allEnvsData).length === 0) {
                // Load environments if not yet cached
                if (!state.environments.length) {
                    state.environments = await Api.getEnvironments();
                }
                const realEnvs = state.environments
                    .filter(e => e.id !== 'ALL' && e.configured)
                    .map(e => e.id);

                if (realEnvs.length === 0) {
                    showError('No CPI environments are configured');
                    return;
                }

                state.allEnvsData = await Api.getAllSummaries(realEnvs, pkg);
                state.allEnvUrlInfo = {};
                allEnvsDataPackage = pkg;
            }

            dashTitle.textContent = `${pkg} — ALL Environments`;
            loadDashMeta(pkg, null, null);
            await renderAllSection(activeSection);
            showView('dashboard');
        } catch (err) {
            showError(`Failed to load all environments: ${err.message}`);
        }
    }

    async function renderAllSection(section) {
        dashContent.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px">Loading…</p></div>';

        switch (section) {
            case 'urls':
                await renderAllConfiguredUrls();
                break;
            case 'configurations':
                Components.renderConfigurationsAll(dashContent, state.allEnvsData);
                break;
            case 'mpls':
                Components.renderMPLsAll(dashContent, state.allEnvsData, {
                    filters: state.filters,
                    additionalFilters: state.mplAdditionalFilters
                });
                break;
            case 'overview':
            default:
                Components.renderOverviewAll(dashContent, state.allEnvsData, {
                    showHealth: state.uiConfig.showPackageOverviewHealth
                });
                break;
        }
    }

    async function renderSection(section) {
        dashContent.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px">Loading…</p></div>';

        switch (section) {
            case 'urls':
                await renderConfiguredUrls();
                break;
            case 'mpls':
                Components.renderMPLs(dashContent, state.iflows, {
                    onRefresh: (filters) => reloadWithFilters(filters),
                    env: state.env,
                    filters: state.filters,
                    additionalFilters: state.mplAdditionalFilters
                });
                break;
            case 'configurations':
                Components.renderConfigurations(dashContent, state.iflows);
                break;
            case 'overview':
            default:
                Components.renderOverview(dashContent, state.iflows, {
                    showHealth: state.uiConfig.showPackageEnvironmentOverviewHealth,
                    showMplsSection: state.uiConfig.showMplsSection
                });
                break;
        }
    }

    /** Extract URLs and sap-client from external params for a single environment */
    async function fetchURLsAsync() {
        try {
            const allConfigs = [];
            state.iflows.forEach(f => (f.configurations || []).forEach(c => allConfigs.push(c)));
            if (allConfigs.length === 0) {
                return null;
            }
            const parameters = allConfigs.map(c => ({
                key: c.ParameterKey || c.parameterKey || c.key || '',
                value: c.ParameterValue || c.parameterValue || c.value || ''
            }));
            return await Api.extractURLs(parameters);
        } catch {
            return null;
        }
    }

    async function renderConfiguredUrls() {
        if (!state.urlInfo) {
            state.urlInfo = await fetchURLsAsync();
        }
        Components.renderConfiguredUrls(dashContent, state.urlInfo);
    }

    async function renderAllConfiguredUrls() {
        const envIds = Object.keys(state.allEnvsData || {});
        const missing = envIds.filter(env => !state.allEnvUrlInfo.hasOwnProperty(env));

        if (missing.length) {
            const results = await Promise.all(missing.map(async env => {
                const envData = state.allEnvsData[env];
                if (!envData || envData.error) {
                    return [env, { error: envData && envData.error ? envData.error : 'Unavailable', info: null }];
                }
                const parameters = [];
                (envData.data || []).forEach(f => (f.configurations || []).forEach(c => {
                    parameters.push({
                        key: c.ParameterKey || c.parameterKey || c.key || '',
                        value: c.ParameterValue || c.parameterValue || c.value || ''
                    });
                }));
                if (!parameters.length) {
                    return [env, { error: null, info: null }];
                }
                try {
                    const info = await Api.extractURLs(parameters);
                    return [env, { error: null, info }];
                } catch (err) {
                    return [env, { error: err.message, info: null }];
                }
            }));

            results.forEach(([env, value]) => {
                state.allEnvUrlInfo[env] = value;
            });
        }

        Components.renderConfiguredUrlsAll(dashContent, state.allEnvUrlInfo);
    }

    /** Re-fetch the package summary with new MPL filters and re-render MPLs tab */
    async function reloadWithFilters({ status, top, timerange, dateFrom }) {
        // Update state filters
        state.filters.status = status || '';
        state.filters.timerange = timerange || '';

        // Silently update the URL to reflect the new filters
        Router.replaceFilters({
            status: state.filters.status,
            message: state.filters.message,
            messagetype: state.filters.messagetype,
            mplid: state.filters.mplid,
            timerange: state.filters.timerange,
            additionalFilters: state.filters.additional
        });

        dashContent.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px">Refreshing…</p></div>';
        try {
            // Use the resolved technical packageId
            state.iflows = await Api.getPackageSummary(state.env, state.packageId || state.package, { top, status, dateFrom });
            Components.renderMPLs(dashContent, state.iflows, {
                onRefresh: (f) => reloadWithFilters(f),
                env: state.env,
                filters: state.filters,
                additionalFilters: state.mplAdditionalFilters
            });
        } catch (err) {
            dashContent.innerHTML = `<div class="empty-state"><span class="empty-state-icon">⚠️</span><p>${Components.escapeHtml(err.message)}</p></div>`;
        }
    }

    // ── Tab management ───────────────────────────

    function activateTab(section) {
        dashTabs.querySelectorAll('.tab').forEach(tab => {
            tab.classList.toggle('active', tab.dataset.section === section);
        });
    }

    function initTabs() {
        dashTabs.addEventListener('click', (e) => {
            const tab = e.target.closest('.tab');
            if (!tab) return;
            if (tab.style.display === 'none') return;
            const section = tab.dataset.section;
            state.section = section;
            activateTab(section);
            const currentRoute = Router.parse();
            // When switching tabs, clear filter params (they are MPL-specific)
            const navParams = getRouteReference({ env: state.env, section });
            if (section === 'mpls') {
                // Preserve filter params when navigating to mpls tab
                Object.assign(navParams, {
                    status: currentRoute.status || '',
                    message: currentRoute.message || '',
                    messagetype: currentRoute.messagetype || '',
                    mplid: currentRoute.mplid || '',
                    timerange: currentRoute.timerange || '',
                    additionalFilters: currentRoute.additionalFilters || {}
                });
            }
            Router.navigate(navParams);
        });
    }

    // ── Search bar ───────────────────────────────

    function initSearch() {
        function doSearch() {
            const input = searchInput.value.trim();
            if (!input) return;
            // Auto-detect MID pattern
            if (/^(MID|AI)-\d+$/i.test(input)) {
                Router.navigate({ mid: input.toUpperCase() });
            } else {
                Router.navigate({ package: input });
            }
        }
        btnSearch.addEventListener('click', doSearch);
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') doSearch();
        });
    }

    // ── Initialize ───────────────────────────────

    async function init() {
        await loadCapabilities();
        initSearch();
        initTabs();

        // Title link → navigate to package directory
        const titleLink = document.getElementById('titleLink');
        if (titleLink) {
            titleLink.addEventListener('click', (e) => {
                e.preventDefault();
                searchInput.value = '';
                Router.navigate({});
            });
        }

        Router.onRouteChange(handleRoute);
        const initialRoute = Router.parse();
        handleRoute(initialRoute);
    }

    document.addEventListener('DOMContentLoaded', init);

    return { state };
})();
