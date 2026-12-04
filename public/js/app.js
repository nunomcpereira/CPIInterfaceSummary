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
        debugMode: false,
        mplAdditionalFilters: ['IdTech', 'IdBusiness', 'SAP_Receiver'],
        uiConfig: {
            showPackageOverviewHealth: true,
            showPackageEnvironmentOverviewHealth: true,
            showMplsSection: true,
            showConfigurationsSection: true,
            showUrlsSection: true,
            showAiInsights: false
        },
        // Filter state (from URL)
        filters: {
            status: '',
            message: '',
            messagetype: '',
            additional: {},
            mplid: '',
            timerange: '',
            from: '',   // ISO, only for timerange === 'custom'
            to: ''
        }
    };

    // Tracks which package is currently loaded in state.allEnvsData
    let allEnvsDataPackage = '';
    let allEnvsDataScope = 'recent';
    let currentLoadingSession = null;

    function getAllEnvsDataScope(section, filters = state.filters) {
        if (normalizeDashboardSection(section || 'overview') !== 'mpls') {
            return 'recent';
        }
        if (filters.timerange === 'custom') return `mpls:custom:${filters.from}:${filters.to}`;
        return `mpls:${filters.timerange || 'all'}`;
    }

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
            state.debugMode = !!health.debugMode;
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
            state.debugMode = false;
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

    function formatDuration(ms) {
        const safe = Number(ms || 0);
        if (safe < 1000) return `${Math.round(safe)} ms`;
        return `${(safe / 1000).toFixed(2)} s`;
    }

    function escapeLoadingText(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function buildLoadingMarkup(message = 'Loading…', session = null) {
        if (!state.debugMode || !session) {
            return `<div class="spinner"></div><p>${escapeLoadingText(message)}</p>`;
        }

        const steps = session.steps.map(step => {
            const icon = step.status === 'completed' ? '✓' : (step.status === 'failed' ? '!' : '…');
            const duration = step.durationMs != null ? formatDuration(step.durationMs) : 'running';
            return `<div class="loading-step ${escapeLoadingText(step.status)}">
                <div class="loading-step-icon">${icon}</div>
                <div>
                    <div class="loading-step-name">${escapeLoadingText(step.label)}</div>
                    ${step.detail ? `<div class="loading-step-detail">${escapeLoadingText(step.detail)}</div>` : ''}
                    ${step.error ? `<div class="loading-step-error">${escapeLoadingText(step.error)}</div>` : ''}
                </div>
                <div class="loading-step-duration">${escapeLoadingText(duration)}</div>
            </div>`;
        }).join('');

        const totalElapsedMs = performance.now() - session.startedAt;
        return `<div class="loading-panel">
            <div class="loading-panel-header">
                <div class="spinner"></div>
                <div>
                    <div class="loading-panel-title">${escapeLoadingText(session.title || message)}</div>
                    <div class="loading-panel-subtitle">${escapeLoadingText(session.currentStep || 'Preparing request…')}</div>
                </div>
                <div class="loading-panel-total">${escapeLoadingText(formatDuration(totalElapsedMs))}</div>
            </div>
            <div class="loading-step-list">${steps || `<div class="loading-step running"><div class="loading-step-icon">…</div><div><div class="loading-step-name">${escapeLoadingText(message)}</div></div><div class="loading-step-duration">running</div></div>`}</div>
        </div>`;
    }

    function renderLoadingHost(host, message = 'Loading…', session = null) {
        if (!host) return;
        host.innerHTML = buildLoadingMarkup(message, session);
    }

    function showLoading(message = 'Loading…', host = views.loading) {
        renderLoadingHost(host, message, state.debugMode ? currentLoadingSession : null);
        if (host === views.loading) {
            showView('loading');
        }
    }

    function beginLoadingSession(title, { host = views.loading, context = {} } = {}) {
        currentLoadingSession = {
            title,
            host,
            context,
            steps: [],
            currentStep: '',
            startedAt: performance.now(),
            startedAtIso: new Date().toISOString()
        };
        showLoading(title, host);
        return currentLoadingSession;
    }

    async function runLoadingStep(session, label, task, { detail = '' } = {}) {
        if (!session) return task();

        const step = {
            label,
            detail,
            status: 'running',
            startedAt: performance.now(),
            durationMs: null,
            error: ''
        };
        session.currentStep = label;
        session.steps.push(step);
        renderLoadingHost(session.host, session.title, session);

        try {
            const result = await task();
            step.status = 'completed';
            step.durationMs = performance.now() - step.startedAt;
            session.currentStep = '';
            // Inline hosts (e.g. the Messages panel on refresh) are also where the
            // final "Render …" step draws its result: redrawing the loading panel
            // there would wipe that result and leave the spinner up forever. The
            // next step (if any) redraws progress when it starts.
            if (session.host === views.loading) {
                renderLoadingHost(session.host, session.title, session);
            }
            return result;
        } catch (err) {
            step.status = 'failed';
            step.durationMs = performance.now() - step.startedAt;
            step.error = err && err.message ? err.message : 'Unknown error';
            session.currentStep = '';
            renderLoadingHost(session.host, session.title, session);
            throw err;
        }
    }

    function finishLoadingSession(session, status = 'completed', extra = {}) {
        if (!session) return;

        const payload = {
            title: session.title,
            status,
            context: session.context,
            startedAt: session.startedAtIso,
            totalDurationMs: Number((performance.now() - session.startedAt).toFixed(2)),
            steps: session.steps.map(step => ({
                label: step.label,
                detail: step.detail,
                status: step.status,
                durationMs: step.durationMs == null ? null : Number(step.durationMs.toFixed(2)),
                error: step.error || ''
            })),
            extra
        };

        if (currentLoadingSession === session) {
            currentLoadingSession = null;
        }

        if (state.debugMode) {
            void Api.logPerformance(payload).catch(() => {});
        }
    }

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

    function getRecentMplDateFrom() {
        return new Date(Date.now() - (24 * 60 * 60 * 1000)).toISOString();
    }

    function getDefaultMplTimeRange() {
        return '1d';
    }

    function timeRangeToDateFrom(range) {
        if (!range) return '';
        const now = Date.now();
        const offsets = {
            '5m': 5 * 60 * 1000,
            '1h': 60 * 60 * 1000,
            '1d': 24 * 60 * 60 * 1000,
            '1w': 7 * 24 * 60 * 60 * 1000,
            '1M': 30 * 24 * 60 * 60 * 1000
        };
        const ms = offsets[range];
        if (!ms) return '';
        return new Date(now - ms).toISOString();
    }

    function describeTimeRange(filters) {
        if (filters.timerange === 'custom') {
            const fmt = (iso) => iso ? new Date(iso).toLocaleString() : '…';
            return `Custom range ${fmt(filters.from)} → ${fmt(filters.to)}`;
        }
        return filters.timerange ? `Time range ${filters.timerange}` : 'All time';
    }

    function buildSummaryOptions(section, filters = state.filters) {
        const activeSection = normalizeDashboardSection(section || 'overview');
        const apiOpts = { top: 20 };

        if (activeSection === 'mpls') {
            if (filters.status) {
                apiOpts.status = filters.status;
            }
            if (filters.timerange === 'custom') {
                if (filters.from) apiOpts.dateFrom = filters.from;
                if (filters.to) apiOpts.dateTo = filters.to;
                return apiOpts;
            }
            const dateFrom = timeRangeToDateFrom(filters.timerange);
            if (dateFrom) {
                apiOpts.dateFrom = dateFrom;
            }
            return apiOpts;
        }

        apiOpts.dateFrom = getRecentMplDateFrom();
        return apiOpts;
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
            const session = beginLoadingSession('Resolving MID', {
                context: { route: 'mid-resolution', mid: route.mid }
            });
            try {
                const res = await runLoadingStep(session, 'Resolve MID to package', () => Api.resolveMid(route.mid), {
                    detail: route.mid
                });
                if (res.packageName) {
                    resolvedPackage = res.packageName;
                    finishLoadingSession(session, 'completed', { packageName: resolvedPackage });
                } else {
                    finishLoadingSession(session, 'failed', { reason: 'Package not found for MID' });
                    showError(`Could not resolve "${route.mid}" to a package. Verify the MID is correct or that DOCS_AND_TAGS_URL is configured.`);
                }
            } catch (err) {
                finishLoadingSession(session, 'failed', { reason: err.message });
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
            timerange: state.section === 'mpls' ? (route.timerange || getDefaultMplTimeRange()) : (route.timerange || ''),
            from: route.from || '',
            to: route.to || ''
        };

        if (state.section === 'mpls' && !route.timerange) {
            Router.replaceFilters({
                status: state.filters.status,
                message: state.filters.message,
                messagetype: state.filters.messagetype,
                mplid: state.filters.mplid,
                timerange: state.filters.timerange,
                additionalFilters: state.filters.additional
            });
        }

        // 4) Full dashboard
        await showDashboard(resolvedPackage, state.env, state.section);
    }

    // ── Package Directory (landing) ──────────────

    // v3: directory now merges CSV + CPI-only packages; bump key to drop stale v2 caches.
    const PKG_CACHE_KEY = 'cpi_pkg_directory_v3';
    const PKG_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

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

        const session = beginLoadingSession('Loading package directory', {
            context: { view: 'packages' }
        });
        try {
            const response = await runLoadingStep(session, 'Fetch package directory', () => Api.getPackageDirectory());
            const packages = response.packages || [];
            state.docsEnabled = !!response.docsEnabled;
            applyDocsCapabilities();
            if (!packages.length) {
                finishLoadingSession(session, 'completed', { packages: 0 });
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
            await runLoadingStep(session, 'Render package directory', async () => {
                Components.renderPackageList(pkgListContainer, packages, {
                    docsEnabled: state.docsEnabled,
                    onSelect: (pkg) => Router.navigate({ package: pkg })
                });
            }, {
                detail: `${packages.length} packages`
            });
            finishLoadingSession(session, 'completed', { packages: packages.length });
            showView('packages');
        } catch (err) {
            finishLoadingSession(session, 'failed', { reason: err.message });
            // Fallback: show welcome card if CSV not available
            console.warn('Package directory unavailable:', err.message);
            showView('welcome');
        }
    }

    // ── Environment Selector ─────────────────────

    async function showEnvironmentSelector(pkg) {
        const session = beginLoadingSession('Loading environment selector', {
            context: { view: 'environments', package: pkg }
        });
        try {
            const [envs, meta] = await runLoadingStep(session, 'Load environments and package metadata', () => Promise.all([
                Api.getEnvironments(),
                Api.getPackageMeta(pkg).catch(() => null)
            ]));
            state.environments = envs;
            envSubtitle.textContent = `Interface Package: ${pkg}`;

            const configuredEnvIds = envs
                .filter(env => env.id !== 'ALL' && env.configured)
                .map(env => env.id);

            const envMidBadge = document.getElementById('envMidBadge');
            if (envMidBadge) {
                const mids = meta && meta.midReferences
                    ? [...new Set(meta.midReferences.split(',').map(s => s.trim()).filter(s => /^MID-\d+$/i.test(s)))].join(', ')
                    : '';
                envMidBadge.textContent = mids || '';
                envMidBadge.style.display = mids ? '' : 'none';
            }

            await runLoadingStep(session, 'Render environment selector', async () => {
                envHealthDashboard.innerHTML = '';
                envHealthDashboard.style.display = state.uiConfig.showPackageOverviewHealth ? '' : 'none';
                Components.renderEnvironmentTiles(envTiles, envs, pkg, {}, getRouteReference());
            });
            finishLoadingSession(session, 'completed', { environments: envs.length });
            showView('environments');

            if (state.uiConfig.showPackageOverviewHealth && configuredEnvIds.length) {
                if (state.debugMode) {
                    const healthSession = beginLoadingSession('Loading environment health', {
                        host: envHealthDashboard,
                        context: { view: 'environment-health', package: pkg }
                    });
                    try {
                        const envHealthData = await runLoadingStep(healthSession, 'Load recent environment health summary', () => Api.getAllHealthSummaries(configuredEnvIds, pkg, {
                            top: 20,
                            dateFrom: getRecentMplDateFrom()
                        }), {
                            detail: `${configuredEnvIds.length} environments`
                        });
                        await runLoadingStep(healthSession, 'Render environment health', async () => {
                            Components.renderEnvironmentHealthDashboard(envHealthDashboard, envs, envHealthData);
                            Components.renderEnvironmentTiles(envTiles, envs, pkg, envHealthData, getRouteReference());
                        });
                        finishLoadingSession(healthSession, 'completed', { environments: configuredEnvIds.length });
                    } catch (healthErr) {
                        finishLoadingSession(healthSession, 'failed', { reason: healthErr.message });
                        console.warn('Environment health unavailable:', healthErr.message);
                        envHealthDashboard.innerHTML = '';
                    }
                } else {
                    Api.getAllHealthSummaries(configuredEnvIds, pkg, {
                        top: 20,
                        dateFrom: getRecentMplDateFrom()
                    }).then(envHealthData => {
                        Components.renderEnvironmentHealthDashboard(envHealthDashboard, envs, envHealthData);
                        Components.renderEnvironmentTiles(envTiles, envs, pkg, envHealthData, getRouteReference());
                    }).catch(healthErr => {
                        console.warn('Environment health unavailable:', healthErr.message);
                        envHealthDashboard.innerHTML = '';
                    });
                }
            }
        } catch (err) {
            finishLoadingSession(session, 'failed', { reason: err.message });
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
            const plainDesc = pkg && pkg.Description ? Components.stripHtml(pkg.Description) : '';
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

        const session = beginLoadingSession(`Loading ${Components.sectionLabel(activeSection)}`, {
            context: { view: 'dashboard', package: pkg, env, section: activeSection }
        });
        activateTab(activeSection);

        try {
            // Resolve the human-readable package name to the CPI technical Id
            // (if we already resolved for this package+env, skip)
            if (state.packageId && state.package === pkg && state.env === env) {
                // already resolved
            } else {
                const resolved = await runLoadingStep(session, 'Resolve package technical ID', () => Api.resolvePackageId(env, pkg), {
                    detail: `${pkg} on ${env}`
                });
                state.packageId = resolved.packageId;
                state.packageName = resolved.packageName;
            }

            dashTitle.textContent = `${state.packageName} — ${env}`;
            await runLoadingStep(session, 'Load package metadata', () => loadDashMeta(state.packageName, env, state.packageId));

            const apiOpts = buildSummaryOptions(activeSection);

            // Use the technical packageId for CPI API calls
            state.iflows = await runLoadingStep(session, 'Load package summary', () => Api.getPackageSummary(env, state.packageId, apiOpts), {
                detail: activeSection === 'mpls' ? 'Includes message data for selected time range' : 'Includes recent 24h message summary'
            });
            state.urlInfo = null;
            await runLoadingStep(session, `Render ${Components.sectionLabel(activeSection)}`, () => renderSection(activeSection));
            finishLoadingSession(session, 'completed', { iflows: state.iflows.length });
            showView('dashboard');
        } catch (err) {
            finishLoadingSession(session, 'failed', { reason: err.message });
            showError(`Failed to load data from ${env}: ${err.message}`);
        }
    }

    // ── ALL-environments dashboard ───────────────

    async function showAllDashboard(pkg, section) {
        const activeSection = normalizeDashboardSection(section || 'overview');
        const session = beginLoadingSession(`Loading ${Components.sectionLabel(activeSection)}`, {
            context: { view: 'dashboard-all', package: pkg, section: activeSection }
        });
        activateTab(activeSection);

        try {
            // Re-use cached data if same package
            const requestedScope = getAllEnvsDataScope(activeSection);
            if (
                allEnvsDataPackage !== pkg ||
                Object.keys(state.allEnvsData).length === 0 ||
                allEnvsDataScope !== requestedScope
            ) {
                // Load environments if not yet cached
                if (!state.environments.length) {
                    state.environments = await runLoadingStep(session, 'Load configured environments', () => Api.getEnvironments());
                }
                const realEnvs = state.environments
                    .filter(e => e.id !== 'ALL' && e.configured)
                    .map(e => e.id);

                if (realEnvs.length === 0) {
                    showError('No CPI environments are configured');
                    return;
                }

                state.allEnvsData = await runLoadingStep(session, 'Load environment summaries', () => Api.getAllSummaries(realEnvs, pkg, buildSummaryOptions(activeSection)), {
                    detail: `${realEnvs.length} environments`
                });
                state.allEnvUrlInfo = {};
                allEnvsDataPackage = pkg;
                allEnvsDataScope = requestedScope;
            }

            dashTitle.textContent = `${pkg} — ALL Environments`;
            await runLoadingStep(session, 'Load package metadata', () => loadDashMeta(pkg, null, null));
            await runLoadingStep(session, `Render ${Components.sectionLabel(activeSection)}`, () => renderAllSection(activeSection));
            finishLoadingSession(session, 'completed', { environments: Object.keys(state.allEnvsData).length });
            showView('dashboard');
        } catch (err) {
            finishLoadingSession(session, 'failed', { reason: err.message });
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
                    onRefresh: (filters) => reloadAllWithFilters(filters),
                    filters: state.filters,
                    additionalFilters: state.mplAdditionalFilters,
                    showAiInsights: state.uiConfig.showAiInsights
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
                    additionalFilters: state.mplAdditionalFilters,
                    showAiInsights: state.uiConfig.showAiInsights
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
    async function reloadWithFilters({ status, top, timerange, dateFrom, dateTo, from, to }) {
        // Update state filters
        state.filters.status = status || '';
        state.filters.timerange = timerange || '';
        state.filters.from = timerange === 'custom' ? (from || '') : '';
        state.filters.to = timerange === 'custom' ? (to || '') : '';

        // Silently update the URL to reflect the new filters
        Router.replaceFilters({
            status: state.filters.status,
            message: state.filters.message,
            messagetype: state.filters.messagetype,
            mplid: state.filters.mplid,
            timerange: state.filters.timerange,
            from: state.filters.from,
            to: state.filters.to,
            additionalFilters: state.filters.additional
        });

        const session = beginLoadingSession('Refreshing Messages', {
            host: dashContent,
            context: { view: 'mpls-refresh', env: state.env, package: state.package }
        });
        try {
            // Use the resolved technical packageId
            state.iflows = await runLoadingStep(session, 'Load filtered message summary', () => Api.getPackageSummary(state.env, state.packageId || state.package, { top, status, dateFrom, dateTo }), {
                detail: describeTimeRange(state.filters)
            });
            await runLoadingStep(session, 'Render Messages', async () => {
                Components.renderMPLs(dashContent, state.iflows, {
                    onRefresh: (f) => reloadWithFilters(f),
                    env: state.env,
                    filters: state.filters,
                    additionalFilters: state.mplAdditionalFilters,
                    showAiInsights: state.uiConfig.showAiInsights
                });
            });
            finishLoadingSession(session, 'completed', { iflows: state.iflows.length });
        } catch (err) {
            finishLoadingSession(session, 'failed', { reason: err.message });
            dashContent.innerHTML = `<div class="empty-state"><span class="empty-state-icon">⚠️</span><p>${Components.escapeHtml(err.message)}</p></div>`;
        }
    }

    async function reloadAllWithFilters({ timerange, dateFrom, dateTo, from, to }) {
        state.filters.timerange = timerange || '';
        state.filters.from = timerange === 'custom' ? (from || '') : '';
        state.filters.to = timerange === 'custom' ? (to || '') : '';

        Router.replaceFilters({
            status: state.filters.status,
            message: state.filters.message,
            messagetype: state.filters.messagetype,
            mplid: state.filters.mplid,
            timerange: state.filters.timerange,
            from: state.filters.from,
            to: state.filters.to,
            additionalFilters: state.filters.additional
        });

        const session = beginLoadingSession('Refreshing Messages', {
            host: dashContent,
            context: { view: 'mpls-refresh-all', package: state.package }
        });
        try {
            const realEnvs = state.environments
                .filter(e => e.id !== 'ALL' && e.configured)
                .map(e => e.id);

            state.allEnvsData = await runLoadingStep(session, 'Load filtered environment summaries', () => Api.getAllSummaries(realEnvs, state.package, {
                top: 20,
                dateFrom: dateFrom || '',
                dateTo: dateTo || ''
            }), {
                detail: describeTimeRange(state.filters)
            });
            allEnvsDataPackage = state.package;
            allEnvsDataScope = getAllEnvsDataScope('mpls');

            await runLoadingStep(session, 'Render Messages', async () => {
                Components.renderMPLsAll(dashContent, state.allEnvsData, {
                    onRefresh: (nextFilters) => reloadAllWithFilters(nextFilters),
                    filters: state.filters,
                    additionalFilters: state.mplAdditionalFilters,
                    showAiInsights: state.uiConfig.showAiInsights
                });
            });
            finishLoadingSession(session, 'completed', { environments: realEnvs.length });
        } catch (err) {
            finishLoadingSession(session, 'failed', { reason: err.message });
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
                    timerange: currentRoute.timerange || getDefaultMplTimeRange(),
                    from: currentRoute.from || '',
                    to: currentRoute.to || '',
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
