/**
 * components.js – UI rendering functions
 *
 * Consolidated view of a CPI package (interface).
 * Features:
 *   - Package list (landing page)
 *   - Overview with MAIN deploy icon + S4 info
 *   - MPL table with expandable rows (error text, custom headers, AI insight)
 *   - External parameters grouped by iFlow
 *   - No variables tab
 */

const Components = (() => {
    const ENV_ACCENT_MAP = {
        DEV: '#0a6ed1',
        TEST: '#e9730c',
        PREPROD: '#8367c7',
        PROD: '#107e3e',
        ALL: 'linear-gradient(90deg, #0a6ed1, #e9730c, #8367c7, #107e3e)'
    };

    const ENV_ACCENT_PALETTE = ['#0a6ed1', '#e9730c', '#107e3e', '#8367c7', '#c0392b', '#008b8b', '#b7791f', '#1d4ed8'];

    // ── Helpers ──────────────────────────────────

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

    function esc(str) {
        if (!str) return '';
        return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function getEnvironmentAccent(envName) {
        const normalized = String(envName || '').trim().toUpperCase();
        if (!normalized) return ENV_ACCENT_PALETTE[0];
        if (ENV_ACCENT_MAP[normalized]) return ENV_ACCENT_MAP[normalized];

        let hash = 0;
        for (let index = 0; index < normalized.length; index++) {
            hash = ((hash << 5) - hash) + normalized.charCodeAt(index);
            hash |= 0;
        }
        return ENV_ACCENT_PALETTE[Math.abs(hash) % ENV_ACCENT_PALETTE.length];
    }

    function environmentStyleAttr(envName, cssProperty = 'background') {
        return `${cssProperty}:${esc(getEnvironmentAccent(envName))}`;
    }

    function formatDate(raw) {
        if (!raw) return '–';
        let d;
        const m = String(raw).match(/Date\((\d+)\)/);
        if (m) d = new Date(parseInt(m[1], 10));
        else d = new Date(raw);
        if (isNaN(d.getTime())) return String(raw);
        const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
        const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        return `<span class="ts-main">${date}</span><br><span class="ts-sub">${time}</span>`;
    }

    function statusBadge(status) {
        const s = (status || 'UNKNOWN').toUpperCase();
        const cls = {
            'COMPLETED':'badge-completed','FAILED':'badge-failed','PROCESSING':'badge-processing',
            'RETRY':'badge-retry','DISCARDED':'badge-discarded','ESCALATED':'badge-error',
            'STARTED':'badge-started','ABANDONED':'badge-error'
        }[s] || 'badge-discarded';
        const icon = {'COMPLETED':'✓','FAILED':'✗','PROCESSING':'⟳','RETRY':'↻','ESCALATED':'⚠','STARTED':'▶'}[s] || '•';
        return `<span class="badge ${cls}">${icon} ${esc(status)}</span>`;
    }

    function deployBadge(status) {
        const s = (status || '').toUpperCase();
        if (s === 'STARTED' || s === 'DEPLOYED')
            return `<span class="badge badge-deployed">● Deployed</span>`;
        if (!s) return `<span class="badge badge-discarded">● Not deployed</span>`;
        return `<span class="badge badge-discarded">${esc(status)}</span>`;
    }

    /** Large deploy icon for the MAIN iFlow in overview */
    function mainDeployIcon(isDeployed) {
        if (isDeployed) {
            return `<span class="main-deploy-icon deployed" title="Interface is deployed and started">
                <svg viewBox="0 0 24 24" width="32" height="32"><path fill="#107e3e" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>
                <span>Interface Deployed</span>
            </span>`;
        }
        return `<span class="main-deploy-icon not-deployed" title="Interface is not deployed">
            <svg viewBox="0 0 24 24" width="32" height="32"><path fill="#bb0000" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
            <span>Interface Not Deployed</span>
        </span>`;
    }

    function sectionLabel(section) {
        return { 'overview':'Overview','mpls':'Messages','configurations':'External Parameters','urls':'Configured URLs' }[section] || section;
    }

    function buildPackageHealth(iflows) {
        const counts = { COMPLETED: 0, FAILED: 0, PROCESSING: 0, OTHER: 0 };
        const safeIflows = Array.isArray(iflows) ? iflows : [];
        let runtimeIssues = 0;
        let configIssues = 0;
        let mplIssues = 0;
        let lastLogStart = '';

        safeIflows.forEach(f => {
            if (f.runtimeError) runtimeIssues++;
            if (f.configError) configIssues++;
            if (f.mplError) mplIssues++;

            (f.mpls || []).forEach(m => {
                const status = (m.status || '').toUpperCase();
                if (counts.hasOwnProperty(status)) counts[status]++; else counts.OTHER++;
                if (!lastLogStart || cmpDate(m.logStart, lastLogStart) > 0) {
                    lastLogStart = m.logStart;
                }
            });
        });

        let level = 'healthy';
        let label = 'Healthy';
        let reason = 'Recent MPL activity shows no failed or processing messages.';
        const totalMessages = counts.COMPLETED + counts.FAILED + counts.PROCESSING + counts.OTHER;

        if (safeIflows.length === 0) {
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
        } else if (runtimeIssues || configIssues || mplIssues) {
            level = 'warning';
            label = 'Partial Data';
            reason = 'Some message or supporting package data could not be loaded cleanly.';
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
            totalArtifacts: safeIflows.length,
            lastLogStart,
            runtimeIssues,
            configIssues,
            mplIssues
        };
    }

    function buildFleetHealth(environments, allEnvsData) {
        const entries = (environments || [])
            .filter(env => env.id !== 'ALL')
            .map(env => {
                if (!env.configured) {
                    return {
                        env: env.id,
                        configured: false,
                        level: 'unavailable',
                        label: 'Not Configured',
                        reason: 'Environment credentials are missing.',
                        summary: null
                    };
                }

                const envData = allEnvsData && allEnvsData[env.id];
                if (!envData) {
                    return {
                        env: env.id,
                        configured: true,
                        level: 'warning',
                        label: 'Loading',
                        reason: 'Health data is not loaded yet.',
                        summary: null
                    };
                }

                if (envData.error) {
                    return {
                        env: env.id,
                        configured: true,
                        level: 'unavailable',
                        label: 'Unavailable',
                        reason: envData.error,
                        summary: null
                    };
                }

                const summary = envData.summary || buildPackageHealth(envData.data || []);
                return {
                    env: env.id,
                    configured: true,
                    level: summary.level,
                    label: summary.label,
                    reason: summary.reason,
                    summary
                };
            });

        const totals = { healthy: 0, warning: 0, critical: 0, unavailable: 0 };
        entries.forEach(entry => {
            if (totals.hasOwnProperty(entry.level)) totals[entry.level]++;
        });

        let overall = 'healthy';
        let overallLabel = 'Healthy';
        let overallReason = 'All configured environments look healthy.';

        if (totals.critical > 0) {
            overall = 'critical';
            overallLabel = 'Attention Required';
            overallReason = `${totals.critical} environment${totals.critical === 1 ? '' : 's'} have critical package health signals.`;
        } else if (totals.warning > 0) {
            overall = 'warning';
            overallLabel = 'Warnings';
            overallReason = `${totals.warning} environment${totals.warning === 1 ? '' : 's'} need review.`;
        } else if (totals.unavailable > 0) {
            overall = 'warning';
            overallLabel = 'Partial Visibility';
            overallReason = `${totals.unavailable} environment${totals.unavailable === 1 ? '' : 's'} are unavailable or not configured.`;
        }

        return { entries, totals, overall, overallLabel, overallReason };
    }

    function healthBadge(level, label) {
        return `<span class="health-status-badge ${esc(level)}">${esc(label)}</span>`;
    }

    function healthMetric(label, value, tone = '') {
        const toneClass = tone ? ` ${tone}` : '';
        return `<div class="health-metric${toneClass}"><span class="health-metric-value">${esc(value)}</span><span class="health-metric-label">${esc(label)}</span></div>`;
    }

    function buildChartSegments(values) {
        const total = values.reduce((sum, item) => sum + item.value, 0);
        if (total <= 0) {
            return {
                total: 0,
                gradient: 'conic-gradient(#dfe3e8 0deg 360deg)'
            };
        }

        let angle = 0;
        const parts = values.filter(item => item.value > 0).map(item => {
            const start = angle;
            angle += (item.value / total) * 360;
            return `${item.color} ${start}deg ${angle}deg`;
        });

        return {
            total,
            gradient: `conic-gradient(${parts.join(', ')})`
        };
    }

    function healthLegendItem(colorClass, label, value) {
        return `<div class="health-legend-item"><span class="health-legend-dot ${esc(colorClass)}"></span><span class="health-legend-label">${esc(label)}</span><span class="health-legend-value">${esc(value)}</span></div>`;
    }

    function healthBarSegments(values) {
        const total = values.reduce((sum, item) => sum + item.value, 0);
        if (total <= 0) {
            return '<div class="health-bar-empty"></div>';
        }
        return values.filter(item => item.value > 0).map(item => {
            const width = (item.value / total) * 100;
            return `<span class="health-bar-segment ${esc(item.className)}" style="width:${width}%"></span>`;
        }).join('');
    }

    function packageHealthMarkup(summary, title, subtitle = '') {
        const dataQualityIssues = summary.runtimeIssues + summary.configIssues + summary.mplIssues;
        const chartValues = [
            { label: 'Completed', value: summary.counts.COMPLETED, color: '#107e3e', className: 'healthy' },
            { label: 'Failed', value: summary.counts.FAILED, color: '#bb0000', className: 'critical' },
            { label: 'Processing', value: summary.counts.PROCESSING, color: '#e9730c', className: 'warning' },
            { label: 'Other / Data Issues', value: summary.counts.OTHER + dataQualityIssues, color: '#6a6d70', className: 'neutral' }
        ];
        const chart = buildChartSegments(chartValues);
        return `<section class="health-dashboard package-health-dashboard ${esc(summary.level)}">
            <div class="health-dashboard-header">
                <div>
                    <div class="health-dashboard-eyebrow">${esc(title)}</div>
                    <h3 class="health-dashboard-title">${healthBadge(summary.level, summary.label)}</h3>
                    <p class="health-dashboard-subtitle">${esc(summary.reason)}</p>
                    ${subtitle ? `<p class="health-dashboard-caption">${esc(subtitle)}</p>` : ''}
                </div>
            </div>
            <div class="health-chart-layout">
                <div class="health-ring-wrap">
                    <div class="health-ring-chart" style="background:${chart.gradient}">
                        <div class="health-ring-center">
                            <span class="health-ring-total">${esc(chart.total)}</span>
                            <span class="health-ring-caption">MPLs</span>
                        </div>
                    </div>
                </div>
                <div class="health-legend-grid">
                    ${healthLegendItem('healthy', 'Completed', summary.counts.COMPLETED)}
                    ${healthLegendItem('critical', 'Failed', summary.counts.FAILED)}
                    ${healthLegendItem('warning', 'Processing', summary.counts.PROCESSING)}
                    ${healthLegendItem('neutral', 'Other / Data Issues', summary.counts.OTHER + dataQualityIssues)}
                </div>
            </div>
        </section>`;
    }

    function fleetHealthMarkup(fleet) {
        const fleetValues = [
            { label: 'Healthy', value: fleet.totals.healthy, color: '#107e3e', className: 'healthy' },
            { label: 'Warnings', value: fleet.totals.warning, color: '#e9730c', className: 'warning' },
            { label: 'Critical', value: fleet.totals.critical, color: '#bb0000', className: 'critical' },
            { label: 'Unavailable', value: fleet.totals.unavailable, color: '#6a6d70', className: 'neutral' }
        ];
        let html = `<section class="health-dashboard fleet-health-dashboard ${esc(fleet.overall)}">
            <div class="health-dashboard-header">
                <div>
                    <div class="health-dashboard-eyebrow">Environment Health</div>
                    <h3 class="health-dashboard-title">${healthBadge(fleet.overall, fleet.overallLabel)}</h3>
                    <p class="health-dashboard-subtitle">${esc(fleet.overallReason)}</p>
                    <p class="health-dashboard-caption">Based on recent MPL status distribution for this package.</p>
                </div>
            </div>
            <div class="health-fleet-summary">
                <div class="health-fleet-bar">${healthBarSegments(fleetValues)}</div>
                <div class="health-legend-grid fleet-legend-grid">
                    ${healthLegendItem('healthy', 'Healthy', fleet.totals.healthy)}
                    ${healthLegendItem('warning', 'Warnings', fleet.totals.warning)}
                    ${healthLegendItem('critical', 'Critical', fleet.totals.critical)}
                    ${healthLegendItem('neutral', 'Unavailable', fleet.totals.unavailable)}
                </div>
            </div>
            <div class="health-env-list">`;

        fleet.entries.forEach(entry => {
            const summary = entry.summary;
            const envValues = summary ? [
                { value: summary.counts.COMPLETED, className: 'healthy' },
                { value: summary.counts.FAILED, className: 'critical' },
                { value: summary.counts.PROCESSING, className: 'warning' },
                { value: summary.counts.OTHER, className: 'neutral' }
            ] : [];
            html += `<article class="health-env-row ${esc(entry.level)}" data-env-health="${esc(entry.env)}">
                <div class="health-env-main">
                    <span class="health-env-name">${esc(entry.env)}</span>
                    ${healthBadge(entry.level, entry.label)}
                </div>
                <div class="health-env-chart-block">
                    <div class="health-env-mini-bar">${summary ? healthBarSegments(envValues) : '<div class="health-bar-empty"></div>'}</div>
                    <div class="health-env-stats-inline">
                        <span>C ${esc(summary ? summary.counts.COMPLETED : '–')}</span>
                        <span>F ${esc(summary ? summary.counts.FAILED : '–')}</span>
                        <span>P ${esc(summary ? summary.counts.PROCESSING : '–')}</span>
                    </div>
                </div>
            </article>`;
        });

        html += '</div></section>';
        return html;
    }

    // ── Breadcrumb ───────────────────────────────

    function renderBreadcrumb(route) {
        const el = document.getElementById('breadcrumb');
        if (!el) return;
        const parts = [];
        if (route.package || route.mid) {
            parts.push(`<a href="${Router.buildUrl({ package: route.package, mid: route.mid })}">${esc(route.mid || route.package)}</a>`);
        }
        if (route.env) {
            parts.push(`<a href="${Router.buildUrl({ package: route.package, mid: route.mid, env: route.env })}">${esc(route.env)}</a>`);
        }
        if (route.section) {
            parts.push(`<span class="breadcrumb-current">${esc(sectionLabel(route.section))}</span>`);
        }
        el.innerHTML = parts.join('<span class="breadcrumb-sep"> › </span>');
    }

    // ── Package List (landing page) ──────────────

    function renderPackageList(container, packages, { onSelect, filterText = '', docsEnabled = true }) {
        const filtered = filterText
            ? packages.filter(p =>
                p.packageName.toLowerCase().includes(filterText) ||
                (docsEnabled && (p.midReferences || '').toLowerCase().includes(filterText)))
            : packages;

        const filterPlaceholder = docsEnabled ? 'Filter packages or MID…' : 'Filter packages…';

        let html = `
            <div class="filters-bar" style="margin-bottom:16px">
                <div class="filter-group" style="flex:1">
                    <input type="text" id="pkgFilter" class="search-input-dark" placeholder="${esc(filterPlaceholder)}"
                           value="${esc(filterText)}" style="width:100%;max-width:400px" />
                </div>
                <span style="font-size:0.8rem;color:var(--color-text-secondary)">${filtered.length} interfaces</span>
            </div>`;

        if (filtered.length === 0) {
            html += `<div class="empty-state"><span class="empty-state-icon">📦</span><p>No packages match your filter.</p></div>`;
        } else {
            html += `<div class="package-list">`;
            filtered.forEach(p => {
                const mids = [...new Set((p.midReferences || '')
                    .split(',')
                    .map(s => s.trim())
                    .filter(s => /^MID-\d+$/i.test(s)))]
                    .join(', ');
                html += `
                    <a class="package-row" href="${Router.buildUrl({ package: p.packageName })}" data-pkg="${esc(p.packageName)}">
                        <div class="package-row-left">
                            <div class="package-row-name">${esc(p.packageName)}</div>
                            ${p.description ? `<div class="package-row-desc">${esc(stripHtml(p.description))}</div>` : ''}
                        </div>
                        <div class="package-row-meta">
                            ${mids ? `<span class="package-mid">${esc(mids)}</span>` : ''}
                        </div>
                    </a>`;
            });
            html += `</div>`;
        }

        container.innerHTML = html;

        // Wire filter
        const filterInput = container.querySelector('#pkgFilter');
        if (filterInput) {
            filterInput.addEventListener('input', () => {
                renderPackageList(container, packages, {
                    onSelect,
                    filterText: filterInput.value.toLowerCase(),
                    docsEnabled
                });
            });
            // Keep focus after re-render
            if (filterText) {
                filterInput.focus();
                filterInput.setSelectionRange(filterInput.value.length, filterInput.value.length);
            }
        }

        // Wire clicks
        container.querySelectorAll('.package-row').forEach(row => {
            row.addEventListener('click', e => {
                e.preventDefault();
                if (onSelect) onSelect(row.dataset.pkg);
            });
        });
    }

    // ── Environment Tiles ────────────────────────

    function renderEnvironmentHealthDashboard(container, environments, allEnvsData) {
        if (!container) return;
        const fleet = buildFleetHealth(environments, allEnvsData);
        container.innerHTML = fleetHealthMarkup(fleet);
    }

    function renderEnvironmentTiles(container, environments, pkg, allEnvsData = {}, routeRef = {}) {
        const fleet = buildFleetHealth(environments, allEnvsData);
        const envMap = Object.fromEntries(fleet.entries.map(entry => [entry.env, entry]));
        container.innerHTML = environments.map(env => `
            <a class="env-tile" data-env="${env.id}" style="--env-accent:${esc(getEnvironmentAccent(env.id))}" href="${Router.buildUrl({ package: routeRef.package || pkg, mid: routeRef.mid, env: env.id })}">
                <div class="env-tile-name">${esc(env.name)}</div>
                <div class="env-tile-host">${esc(env.host || 'Not configured')}</div>
                ${envMap[env.id]
                    ? `<div class="env-tile-health-row">${healthBadge(envMap[env.id].level, envMap[env.id].label)}</div>`
                    : ''}
                <span class="env-tile-status ${env.configured ? 'configured' : 'not-configured'}">
                    ${env.configured ? '● Connected' : '○ Not Configured'}
                </span>
            </a>
        `).join('');

        container.querySelectorAll('.env-tile').forEach(tile => {
            tile.addEventListener('click', e => {
                e.preventDefault();
                Router.navigate({ package: routeRef.package || pkg, mid: routeRef.mid, env: tile.dataset.env });
            });
        });
    }

    // ═════════════════════════════════════════════
    // Dashboard views
    // ═════════════════════════════════════════════

    // ── Overview ─────────────────────────────────

    function renderOverview(container, iflows, { showHealth = true, showMplsSection = true } = {}) {
        const health = buildPackageHealth(iflows);
        const counts = { COMPLETED: 0, FAILED: 0, PROCESSING: 0, OTHER: 0 };
        const allMpls = [];
        iflows.forEach(f => (f.mpls || []).forEach(m => {
            allMpls.push(m);
            const s = (m.status || '').toUpperCase();
            if (counts.hasOwnProperty(s)) counts[s]++; else counts.OTHER++;
        }));

        // Determine if the MAIN iFlow is deployed
        const mainIflow = iflows.find(f =>
            (f.name || f.id || '').toUpperCase().includes('MAIN')
        ) || iflows[0];
        const mainRt = mainIflow ? mainIflow.runtime : null;
        const mainStatus = mainRt ? (mainRt.Status || mainRt.status || '') : '';
        const isMainDeployed = ['STARTED', 'DEPLOYED'].includes(mainStatus.toUpperCase());

        // Extract FER_EnabledSubscribers from all configurations
        const enabledSubscribers = extractEnabledSubscribers(iflows);

        let html = '';
        if (showHealth) {
            html = packageHealthMarkup(health, 'Package Health', 'This view combines deployment status, recent MPLs, and data completeness.');
        }

        // MAIN deploy status row
        html += `<div class="overview-top-row">`;
        html += `<div class="overview-main-status">${mainDeployIcon(isMainDeployed)}</div>`;
        html += `</div>`;

        // Status summary cards — clickable to jump to Messages tab with status filter
        const cardClass = showMplsSection ? 'overview-card success clickable' : 'overview-card success';
        const errorCardClass = showMplsSection ? 'overview-card error clickable' : 'overview-card error';
        const warningCardClass = showMplsSection ? 'overview-card warning clickable' : 'overview-card warning';
        const infoCardClass = showMplsSection ? 'overview-card info clickable' : 'overview-card info';
        html += `
            <div class="overview-grid">
                <div class="${cardClass}" data-status="COMPLETED" title="${showMplsSection ? 'View completed messages' : 'Messages section hidden'}"><div class="overview-card-value">${counts.COMPLETED}</div><div class="overview-card-label">Completed</div></div>
                <div class="${errorCardClass}" data-status="FAILED" title="${showMplsSection ? 'View failed messages' : 'Messages section hidden'}"><div class="overview-card-value">${counts.FAILED}</div><div class="overview-card-label">Failed</div></div>
                <div class="${warningCardClass}" data-status="PROCESSING" title="${showMplsSection ? 'View processing messages' : 'Messages section hidden'}"><div class="overview-card-value">${counts.PROCESSING}</div><div class="overview-card-label">Processing</div></div>
                <div class="${infoCardClass}" data-status="" title="${showMplsSection ? 'View all messages' : 'Messages section hidden'}"><div class="overview-card-value">${counts.OTHER}</div><div class="overview-card-label">Other</div></div>
            </div>`;

        // iFlow deployment strip — with subscriber active/inactive badges
        html += `<h3 class="dash-section-title">Artifacts in this Package</h3>`;
        html += `<div class="iflow-strip">`;
        iflows.forEach(f => {
            const rt = f.runtime;
            const st = rt ? (rt.Status || rt.status || '') : '';
            const ver = rt ? (rt.Version || rt.version || '–') : '–';
            const flowName = f.name || f.id || '';

            // Determine subscriber status from FER_EnabledSubscribers
            const isDeployed = ['STARTED', 'DEPLOYED'].includes(st.toUpperCase());
            const subscriberHtml = getSubscriberBadge(flowName, enabledSubscribers, isDeployed);

            html += `<div class="iflow-chip">
                <div class="iflow-chip-name">${esc(flowName)}</div>
                <div class="iflow-chip-meta">${deployBadge(st)} <span class="iflow-chip-ver">v${esc(ver)}</span></div>
                ${subscriberHtml}
            </div>`;
        });
        html += `</div>`;

        // Recent messages (clickable links to MPLs tab)
        if (allMpls.length > 0) {
            allMpls.sort((a, b) => cmpDate(b.logStart, a.logStart));
            html += `<h3 class="dash-section-title">Recent Messages (latest 5)</h3>`;
            html += showMplsSection ? mplTableLinked(allMpls.slice(0, 5)) : mplTable(allMpls.slice(0, 5), true);
        }

        container.innerHTML = html;

        // Wire clickable status cards → navigate to Messages tab with status filter
        if (showMplsSection) {
            container.querySelectorAll('.overview-card.clickable').forEach(card => {
                card.addEventListener('click', () => {
                    const status = card.dataset.status || '';
                    const route = Router.parse();
                    Router.navigate({
                        package: route.package,
                        mid: route.mid,
                        env: route.env,
                        section: 'mpls',
                        status: status
                    });
                });
            });

            // Wire "recent messages" links to navigate to MPLs tab with expand hint
            container.querySelectorAll('.mpl-link-row').forEach(row => {
                row.addEventListener('click', (e) => {
                    e.preventDefault();
                    const guid = row.dataset.guid;
                    // Store the guid to auto-expand after the MPLs tab renders
                    sessionStorage.setItem('expandGuid', guid);
                    const currentRoute = Router.parse();
                    Router.navigate({
                        package: currentRoute.package,
                        mid: currentRoute.mid,
                        env: currentRoute.env,
                        section: 'mpls'
                    });
                });
            });
        }
    }

    /**
     * Extract enabled subscriber names from FER_EnabledSubscribers parameters.
     * The parameter value is typically a comma-separated list of subscriber names.
     * Returns { found: boolean, subscribers: Set<string> (uppercased for matching) }
     */
    function extractEnabledSubscribers(iflows) {
        const result = { found: false, names: new Set() };
        iflows.forEach(f => {
            (f.configurations || []).forEach(c => {
                const key = (c.ParameterKey || c.parameterKey || c.key || '').trim();
                if (key === 'FER_EnabledSubscribers') {
                    result.found = true;
                    const val = (c.ParameterValue || c.parameterValue || c.value || '').trim();
                    if (val) {
                        // Split by comma, semicolon or pipe — normalize
                        val.split(/[,;|]/).forEach(name => {
                            const trimmed = name.trim();
                            if (trimmed) result.names.add(trimmed.toUpperCase());
                        });
                    }
                }
            });
        });
        return result;
    }

    /**
     * Build a subscriber badge HTML for an iFlow.
     * If FER_EnabledSubscribers exists in any config, show Active/Inactive.
     * - MAIN and publish iFlows: active/inactive derived from deployed status.
     * - Subscribe iFlows: active/inactive from the FER_EnabledSubscribers list.
     * - Other iFlows: no badge.
     * Skip entirely if the parameter was not found at all (not all packages use it).
     */
    function getSubscriberBadge(flowName, enabledSubscribers, isDeployed) {
        if (!enabledSubscribers.found) return '';

        const nameLower = (flowName || '').toLowerCase();
        const nameUpper = (flowName || '').toUpperCase();

        // MAIN and publish iFlows inherit active/inactive from deployed status
        if (nameLower.includes('main') || nameLower.includes('publish')) {
            if (isDeployed) {
                return `<div class="iflow-chip-subscribers"><span class="subscriber-badge active">● Active</span></div>`;
            }
            return `<div class="iflow-chip-subscribers"><span class="subscriber-badge inactive">○ Inactive</span></div>`;
        }

        // Subscriber iFlows: derive from FER_EnabledSubscribers list
        if (nameLower.includes('subscribe')) {
            // The second condition here (nameUpper.includes(sub)) already
            // subsumes the old second pass, which re-checked the same thing
            // gated by sub.length >= 3 — since it never matched anything this
            // first loop hadn't already matched, it was dead code.
            let isActive = false;
            for (const sub of enabledSubscribers.names) {
                if (nameUpper.includes(sub) || sub.includes(nameUpper)) {
                    isActive = true;
                    break;
                }
            }
            if (isActive) {
                return `<div class="iflow-chip-subscribers"><span class="subscriber-badge active">● Active</span></div>`;
            }
            return `<div class="iflow-chip-subscribers"><span class="subscriber-badge inactive">○ Inactive</span></div>`;
        }

        return '';
    }


    function renderConfiguredUrls(container, info) {
        if (!info || ((!info.urls || info.urls.length === 0) && !info.sapClient)) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔗</span><p>No configured URLs or sap-client values were found in the package parameters.</p></div>`;
            return;
        }

        let html = '<div class="urls-layout">';

        html += `<div class="url-panel">
            <div class="url-panel-title">Connection Context</div>
            <div class="url-summary-grid">`;

        if (info.sapClient) {
            html += `<div class="url-summary-card">
                <span class="url-summary-label">sap-client</span>
                <span class="url-summary-value">${esc(info.sapClient)}</span>
            </div>`;
        }

        html += `<div class="url-summary-card">
            <span class="url-summary-label">URLs Found</span>
            <span class="url-summary-value">${esc((info.urls || []).length)}</span>
        </div>`;
        html += `</div></div>`;

        if (info.urls && info.urls.length > 0) {
            html += `<div class="url-panel">
                <div class="url-panel-title">Configured URLs</div>
                <div class="url-card-grid">`;
            info.urls.forEach(u => {
                html += `<article class="url-card">
                    <div class="url-card-key">${esc(u.key)}</div>
                    <a class="url-card-link" href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">${esc(u.url)}</a>
                </article>`;
            });
            html += `</div></div>`;
        }

        html += '</div>';
        container.innerHTML = html;
    }

    function renderConfiguredUrlsAll(container, envUrlInfo) {
        const envIds = Object.keys(envUrlInfo || {});
        if (!envIds.length) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔗</span><p>No configured URLs are available.</p></div>`;
            return;
        }

        let html = '<div class="urls-layout">';
        envIds.forEach(env => {
            const entry = envUrlInfo[env] || { error: null, info: null };
            html += `<section class="url-panel env-url-panel">
                <div class="env-url-panel-header">
                    <span class="env-url-panel-name">${esc(env)}</span>
                    ${entry.error ? `<span class="health-status-badge unavailable">Unavailable</span>` : ''}
                </div>`;

            if (entry.error) {
                html += `<p class="env-url-panel-error">${esc(entry.error)}</p></section>`;
                return;
            }

            const info = entry.info;
            if (!info || ((!info.urls || info.urls.length === 0) && !info.sapClient)) {
                html += `<p class="env-url-panel-empty">No configured URLs or sap-client values found.</p></section>`;
                return;
            }

            html += `<div class="url-summary-grid">`;
            if (info.sapClient) {
                html += `<div class="url-summary-card">
                    <span class="url-summary-label">sap-client</span>
                    <span class="url-summary-value">${esc(info.sapClient)}</span>
                </div>`;
            }
            html += `<div class="url-summary-card">
                <span class="url-summary-label">URLs Found</span>
                <span class="url-summary-value">${esc((info.urls || []).length)}</span>
            </div>`;
            html += `</div>`;

            if (info.urls && info.urls.length > 0) {
                html += `<div class="url-card-grid">`;
                info.urls.forEach(u => {
                    html += `<article class="url-card">
                        <div class="url-card-key">${esc(u.key)}</div>
                        <a class="url-card-link" href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">${esc(u.url)}</a>
                    </article>`;
                });
                html += `</div>`;
            }

            html += `</section>`;
        });
        html += '</div>';
        container.innerHTML = html;
    }

    function normalizeMplAdditionalFilterDefs(additionalFilters = []) {
        return additionalFilters.map(name => ({
            name,
            slug: Router.slugifyFilterName(name)
        }));
    }

    function getCustomHeaderValue(customHeaders, headerName) {
        if (!customHeaders || !headerName) return '';

        const target = String(headerName).toLowerCase();
        const entries = Array.isArray(customHeaders)
            ? customHeaders.map(item => [item.name, item.value])
            : Object.entries(customHeaders);

        for (const [name, value] of entries) {
            if (String(name || '').toLowerCase() === target) {
                return value || '';
            }
        }
        return '';
    }

    function renderAdditionalMplFilterInputs(filterDefs, currentValues = {}, suffix = '') {
        return filterDefs.map(def => `
                <div class="filter-group">
                    <label for="mplFilter${esc(def.slug)}${esc(suffix)}">${esc(def.name)}</label>
                    <input type="text" id="mplFilter${esc(def.slug)}${esc(suffix)}" class="search-input-dark" placeholder="${esc(def.name)}…" style="width:140px" value="${esc(currentValues[def.slug] || '')}"/>
                </div>`).join('');
    }

    // ── Messages (MPLs) ──────────────────────────

    function renderMPLs(container, iflows, { onRefresh, env, filters = {}, additionalFilters = [], showAiInsights = false }) {
        let allMpls = [];
        iflows.forEach(f => (f.mpls || []).forEach(m => allMpls.push({ ...m, _iflow: f.name || f.id })));
        allMpls.sort((a, b) => cmpDate(b.logStart, a.logStart));
        const additionalFilterDefs = normalizeMplAdditionalFilterDefs(additionalFilters);

        // Read filter values from URL (passed via options)
        const urlStatus = (filters.status || '').toUpperCase();
        const urlMessage = filters.message || filters.mplid || '';
        const urlMessageType = filters.messagetype || '';
        const urlAdditionalFilters = filters.additional || {};
        const urlTimeRange = filters.timerange || '1d';

        // Build status dropdown options with selected state from URL
        const statusOptions = [
            { value: '', label: 'All' },
            { value: 'COMPLETED', label: 'Completed' },
            { value: 'FAILED', label: 'Failed' },
            { value: 'PROCESSING', label: 'Processing' },
            { value: 'RETRY', label: 'Retry' },
            { value: 'ESCALATED', label: 'Escalated' },
            { value: 'DISCARDED', label: 'Discarded' }
        ];

        const statusOptionsHtml = statusOptions.map(opt =>
            `<option value="${esc(opt.value)}"${urlStatus === opt.value ? ' selected' : ''}>${esc(opt.label)}</option>`
        ).join('');


        let html = `
            <div class="filters-bar">
                <div class="filter-group">
                    <label for="mplStatus">Status</label>
                    <select id="mplStatus">
                        ${statusOptionsHtml}
                    </select>
                </div>
                ${timeRangeFieldHtml('', urlTimeRange, filters.from, filters.to)}
                <div class="filter-group">
                    <label for="mplTop">Per flow</label>
                    <input type="number" id="mplTop" value="20" min="1" max="100" style="width:60px"/>
                </div>
                <button class="btn btn-outline btn-sm" id="mplRefresh">Refresh</button>
            </div>
            <div class="filters-bar" style="margin-top:-8px; padding-top:8px; border-top:1px solid var(--color-border)">
                <div class="filter-group">
                    <label for="mplFilterGuid">MPL ID</label>
                    <input type="text" id="mplFilterGuid" class="search-input-dark" placeholder="Message GUID…" style="width:160px" value="${esc(urlMessage)}"/>
                </div>
                <div class="filter-group">
                    <label for="mplFilterMessageType">Message Type</label>
                    <input type="text" id="mplFilterMessageType" class="search-input-dark" placeholder="SAP_MessageType…" style="width:140px" value="${esc(urlMessageType)}"/>
                </div>
                ${renderAdditionalMplFilterInputs(additionalFilterDefs, urlAdditionalFilters)}
            </div>`;

        if (allMpls.length === 0) {
            html += `<div class="empty-state"><span class="empty-state-icon">📭</span><p>No messages found for this interface.</p></div>`;
        } else {
            html += mplTableExpandable(allMpls, env, additionalFilters);
        }

        container.innerHTML = html;

        // Refresh handler
        const btn = container.querySelector('#mplRefresh');
        if (btn && onRefresh) {
            btn.addEventListener('click', () => {
                const status = container.querySelector('#mplStatus').value;
                const top = parseInt(container.querySelector('#mplTop').value) || 20;
                const range = readTimeRange(container, '');
                const errorEl = container.querySelector('#mplRangeError');
                if (errorEl) errorEl.textContent = range.error || '';
                if (range.error) return;
                onRefresh({ status, top, ...range });
            });
        }

        // Expand/collapse handlers
        wireExpandableRows(container, env, showAiInsights);

        // ── Client-side filters: MPL ID, Message Type, configured headers, Time range ──
        const filterGuid = container.querySelector('#mplFilterGuid');
        const filterMessageType = container.querySelector('#mplFilterMessageType');
        const additionalFilterInputs = Object.fromEntries(additionalFilterDefs.map(def => [
            def.slug,
            container.querySelector(`#mplFilter${CSS.escape(def.slug)}`)
        ]));
        const statusSelect = container.querySelector('#mplStatus');

        function applyMplFilters() {
            const fGuid = (filterGuid ? filterGuid.value : '').toLowerCase().trim();
            const fMessageType = (filterMessageType ? filterMessageType.value : '').toLowerCase().trim();
            const fAdditional = Object.fromEntries(additionalFilterDefs.map(def => [
                def.slug,
                (additionalFilterInputs[def.slug] ? additionalFilterInputs[def.slug].value : '').toLowerCase().trim()
            ]));
            const bounds = timeRangeBounds(readTimeRange(container, ''));

            container.querySelectorAll('.mpl-row').forEach(row => {
                const guid       = (row.dataset.guid || '').toLowerCase();
                const messageType = (row.dataset.messagetype || '').toLowerCase();
                const logStart   = row.dataset.logstart || '';

                const matchGuid = !fGuid || guid.includes(fGuid);
                const matchMessageType = !fMessageType || messageType.includes(fMessageType);
                const matchAdditional = additionalFilterDefs.every(def => {
                    const currentFilter = fAdditional[def.slug];
                    if (!currentFilter) return true;
                    const rowValue = (row.getAttribute(`data-filter-${def.slug}`) || '').toLowerCase();
                    return rowValue.includes(currentFilter);
                });
                const ts = logStart ? parseTs(logStart) : 0;
                const matchTime = (!bounds.fromMs || ts >= bounds.fromMs) && (!bounds.toMs || ts <= bounds.toMs);

                const show = matchGuid && matchMessageType && matchAdditional && matchTime;
                row.style.display = show ? '' : 'none';
                // Also hide the detail row
                const detailRow = container.querySelector(`#detail-${CSS.escape(row.dataset.guid)}`);
                if (detailRow && !show) detailRow.style.display = 'none';
            });
        }

        /** Sync current filter values to the URL (silently, no page reload) */
        function syncFiltersToUrl() {
            const currentStatus = statusSelect ? statusSelect.value : '';
            const currentMessage = filterGuid ? filterGuid.value.trim() : '';
            const currentMessageType = filterMessageType ? filterMessageType.value.trim() : '';
            const currentRange = readTimeRange(container, '');
            const currentTimeRange = currentRange.timerange;
            const currentAdditionalFilters = Object.fromEntries(additionalFilterDefs.map(def => [
                def.slug,
                additionalFilterInputs[def.slug] ? additionalFilterInputs[def.slug].value.trim() : ''
            ]));

            Router.replaceFilters({
                status: currentStatus,
                message: currentMessage,
                messagetype: currentMessageType,
                mplid: '',
                timerange: currentTimeRange,
                from: currentRange.from,
                to: currentRange.to,
                additionalFilters: currentAdditionalFilters
            });
        }

        // Wire input events for client-side filters + URL sync
        [filterGuid, filterMessageType, ...Object.values(additionalFilterInputs)].forEach(el => {
            if (el) {
                el.addEventListener('input', () => {
                    applyMplFilters();
                    syncFiltersToUrl();
                });
            }
        });

        // Wire status dropdown change to sync URL (status is server-side, but we track it)
        if (statusSelect) {
            statusSelect.addEventListener('change', () => {
                syncFiltersToUrl();
            });
        }

        // Wire time range dropdown — client-side filter + URL sync
        wireTimeRangeField(container, '', (range) => {
            applyMplFilters();
            syncFiltersToUrl();
            if (onRefresh) {
                const status = container.querySelector('#mplStatus').value;
                const top = parseInt(container.querySelector('#mplTop').value) || 20;
                onRefresh({ status, top, ...range });
            }
        });

        // Apply client-side filters immediately if URL had filter values
        if (urlMessage || urlMessageType || urlTimeRange || Object.values(urlAdditionalFilters).some(Boolean)) {
            applyMplFilters();
        }

        // Auto-expand a specific row if navigated from overview
        const expandGuid = sessionStorage.getItem('expandGuid') || filters.mplid || '';
        if (expandGuid) {
            sessionStorage.removeItem('expandGuid');
            const row = container.querySelector(`.mpl-row[data-guid="${CSS.escape(expandGuid)}"]`);
            if (row) {
                row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                row.click();
            }
        } else {
            autoExpandSingleMplRow(container);
        }
    }

    function autoExpandSingleMplRow(container) {
        const visibleRows = Array.from(container.querySelectorAll('.mpl-row')).filter(row => row.style.display !== 'none');
        if (visibleRows.length === 1) {
            visibleRows[0].click();
        }
    }

    /** Compact recent-messages table on overview with clickable rows (links to MPLs tab) */
    function mplTableLinked(mpls) {
        let html = `<div class="table-wrapper"><table class="mpl-table">
            <thead><tr>
                <th>Status</th>
                <th>Flow</th>
                <th>Log Start</th>
                <th>Sender</th>
                <th>Message GUID</th>
            </tr></thead><tbody>`;
        mpls.forEach(m => {
            const guid = m.messageGuid || '';
            html += `<tr class="mpl-link-row mpl-row" data-guid="${esc(guid)}" title="Click to view in Messages tab" style="cursor:pointer">
                <td>${statusBadge(m.status)}</td>
                <td class="flow-name-cell">${esc(m._iflow || m.integrationFlowName || '')}</td>
                <td>${formatDate(m.logStart)}</td>
                <td>${esc(m.sender||'–')}</td>
                <td><span class="guid-cell">${esc(guid)}</span></td>
            </tr>`;
        });
        html += `</tbody></table></div>`;
        return html;
    }

    /** MPL table with expandable rows — clicking a row toggles detail panel */
    function mplTableExpandable(mpls, env, additionalFilters = []) {
        const additionalFilterDefs = normalizeMplAdditionalFilterDefs(additionalFilters);
        let html = `<div class="table-wrapper"><table class="mpl-table">
            <thead><tr>
                <th></th>
                <th>Status</th>
                <th>Flow</th>
                <th>Log Start</th>
                <th>Log End</th>
                <th>Sender</th>
                <th>Receiver</th>
                <th>Message GUID</th>
                <th></th>
            </tr></thead><tbody>`;
        mpls.forEach((m, i) => {
            const guid = m.messageGuid || '';
            const ch = m.customHeaders || {};
            const messageType = getCustomHeaderValue(ch, 'SAP_MessageType') || getCustomHeaderValue(ch, 'SAPMessageType');
            const additionalFilterAttrs = additionalFilterDefs.map(def => ` data-filter-${esc(def.slug)}="${esc(getCustomHeaderValue(ch, def.name))}"`).join('');
            html += `<tr class="mpl-row" data-guid="${esc(guid)}" data-iflow="${esc(m._iflow || m.integrationFlowName || '')}" data-status="${esc(m.status || '')}" data-env="${esc(env)}" data-messagetype="${esc(messageType)}" data-logstart="${esc(m.logStart || '')}"${additionalFilterAttrs}>
                <td class="expand-toggle" title="Click to expand">▶</td>
                <td>${statusBadge(m.status)}</td>
                <td class="flow-name-cell">${esc(m._iflow || m.integrationFlowName || '')}</td>
                <td>${formatDate(m.logStart)}</td>
                <td>${formatDate(m.logEnd)}</td>
                <td>${esc(m.sender||'–')}</td>
                <td>${esc(m.receiver||'–')}</td>
                <td><span class="guid-cell">${esc(guid)}</span></td>
                <td class="mpl-share-cell"><button class="mpl-share-btn" data-guid="${esc(guid)}" title="Copy link to this message">🔗</button></td>
            </tr>`;
            // Detail row (hidden initially)
            html += `<tr class="mpl-detail-row" id="detail-${esc(guid)}" style="display:none">
                <td colspan="9">
                    <div class="mpl-detail-content">
                        <div class="mpl-detail-loading"><div class="inline-spinner"></div> Loading details…</div>
                    </div>
                </td>
            </tr>`;
        });
        html += `</tbody></table></div>`;
        return html;
    }

    function copyTextToClipboard(text) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            return navigator.clipboard.writeText(text).catch(() => fallbackCopyTextToClipboard(text));
        }
        return fallbackCopyTextToClipboard(text);
    }

    function fallbackCopyTextToClipboard(text) {
        return new Promise((resolve, reject) => {
            const textArea = document.createElement('textarea');
            textArea.value = text;
            textArea.setAttribute('readonly', '');
            textArea.style.position = 'fixed';
            textArea.style.top = '0';
            textArea.style.left = '-9999px';
            textArea.style.opacity = '0';

            document.body.appendChild(textArea);
            textArea.focus();
            textArea.select();
            textArea.setSelectionRange(0, textArea.value.length);

            try {
                const copied = document.execCommand('copy');
                document.body.removeChild(textArea);
                if (!copied) {
                    reject(new Error('Clipboard copy command was rejected.'));
                    return;
                }
                resolve();
            } catch (err) {
                document.body.removeChild(textArea);
                reject(err);
            }
        });
    }

    /** Wire click handlers on expandable MPL rows */
    function wireExpandableRows(container, env, showAiInsights = false) {
        // Share buttons — copy a deep-link URL for the specific message
        container.querySelectorAll('.mpl-share-btn').forEach(btn => {
            btn.addEventListener('click', async e => {
                e.stopPropagation();
                const guid = btn.dataset.guid;
                const current = Router.parse();
                const url = window.location.origin + Router.buildUrl({
                    package: current.package,
                    mid: current.mid,
                    env: current.env || env,
                    section: 'mpls',
                    mplid: guid
                });

                try {
                    await copyTextToClipboard(url);
                    const orig = btn.textContent;
                    btn.textContent = '✓';
                    btn.classList.add('mpl-share-btn--copied');
                    setTimeout(() => { btn.textContent = orig; btn.classList.remove('mpl-share-btn--copied'); }, 1500);
                } catch {
                    const orig = btn.textContent;
                    btn.textContent = '!';
                    btn.title = 'Copy failed';
                    setTimeout(() => {
                        btn.textContent = orig;
                        btn.title = 'Copy link to this message';
                    }, 1500);
                }
            });
        });

        container.querySelectorAll('.mpl-row').forEach(row => {
            row.addEventListener('click', async () => {
                const guid = row.dataset.guid;
                const detailRow = container.querySelector(`#detail-${CSS.escape(guid)}`);
                if (!detailRow) return;

                const toggle = row.querySelector('.expand-toggle');
                const isOpen = detailRow.style.display !== 'none';

                if (isOpen) {
                    detailRow.style.display = 'none';
                    toggle.textContent = '▶';
                    return;
                }

                detailRow.style.display = '';
                toggle.textContent = '▼';

                // If already loaded, don't reload
                if (detailRow.dataset.loaded === 'true') return;

                const contentDiv = detailRow.querySelector('.mpl-detail-content');

                // Use per-row env (set in data-env) when env not provided globally (ALL mode)
                const rowEnv = env || row.dataset.env;
                const rowIflow = row.dataset.iflow || '';
                try {
                    const detail = await Api.getMplDetail(rowEnv, guid, rowIflow);
                    detailRow.dataset.loaded = 'true';

                    let dhtml = '';

                    // Error info
                    const errMsg = detail.errorInfo && detail.errorInfo.message;
                    if (errMsg) {
                        dhtml += `<div class="detail-section">
                            <strong>Error Message:</strong>
                            <pre class="error-pre">${esc(errMsg)}</pre>
                        </div>`;
                    }

                    // Custom headers
                    if (detail.customHeaders && detail.customHeaders.length > 0) {
                        dhtml += `<div class="detail-section">
                            <strong>Custom Headers:</strong>
                            <div class="custom-headers-grid">`;
                        detail.customHeaders.forEach(h => {
                            dhtml += `<div class="header-item">
                                <span class="header-name">${esc(h.name)}</span>
                                <span class="header-value">${esc(h.value)}</span>
                            </div>`;
                        });
                        dhtml += `</div></div>`;
                    }

                    if (!dhtml) {
                        dhtml = `<span style="color:var(--color-text-light)">No additional details available.</span>`;
                    }

                    // AI Insight — auto-trigger for failures (even without explicit error text),
                    // only when the server has an LLM configured.
                    const mplStatus = (row.dataset.status || '').toUpperCase();
                    if (showAiInsights && (mplStatus === 'FAILED' || mplStatus === 'ESCALATED')) {
                        dhtml += `<div class="detail-section ai-insight-section" id="ai-insight-${esc(guid)}">
                            <div class="ai-insight-card" style="border-left-color:var(--color-text-light)">
                                <div class="ai-insight-header">🤖 AI Insight</div>
                                <div class="ai-insight-body"><div class="inline-spinner"></div> <em>Checking attachments and analyzing with AI…</em></div>
                            </div>
                        </div>`;
                    }

                    contentDiv.innerHTML = dhtml;

                    // Auto-fetch AI insight for failures
                    if (showAiInsights && (mplStatus === 'FAILED' || mplStatus === 'ESCALATED')) {
                        const aiErrorText = errMsg || `Message ${mplStatus} with no detailed error text available.`;
                        (async () => {
                            const section = document.getElementById(`ai-insight-${guid}`);
                            if (!section) { console.warn('AI insight section not found for', guid); return; }
                            try {
                                const res = await Api.getMplInsight({
                                    errorMessage: aiErrorText,
                                    iflowName: row.dataset.iflow || '',
                                    status: mplStatus,
                                    messageGuid: guid,
                                    // All-environments view has no single env: use the row's.
                                    env: row.dataset.env || env || ''
                                });
                                section.innerHTML = `<div class="ai-insight-card">
                                    <div class="ai-insight-header">🤖 AI Insight</div>
                                    <div class="ai-insight-body">${formatAiText(res.insight)}</div>
                                    ${attachmentNoteHtml(res.attachments)}
                                </div>`;
                            } catch (aiErr) {
                                section.innerHTML = `<div class="ai-insight-card ai-error">AI unavailable: ${esc(aiErr.message)}</div>`;
                            }
                        })();
                    }
                } catch (err) {
                    contentDiv.innerHTML = `<span style="color:var(--color-error)">Failed to load details: ${esc(err.message)}</span>`;
                }
            });
        });
    }

    /** Footnote with attachment counts only: attachment content is never sent to the browser. */
    function attachmentNoteHtml(stats) {
        if (!stats || !stats.total) return '';
        const parts = [`${stats.checked} of ${stats.total} attachment(s) checked`];
        if (stats.withFindings) parts.push(`troubleshooting info found in ${stats.withFindings}`);
        if (stats.skipped) parts.push(`${stats.skipped} skipped (size/type limits)`);
        return `<div class="ai-insight-attachments">📎 ${esc(parts.join(' · '))}</div>`;
    }

    /** Format AI text (newlines to <br>, bullet points) */
    function formatAiText(text) {
        if (!text) return '–';
        return esc(text).replace(/\n/g, '<br>').replace(/- /g, '• ');
    }

    // ── External Parameters (Configurations) ─────

    function configurationSearchMarkup(inputId) {
        return `<div class="filters-bar">
            <div class="filter-group" style="flex:1; min-width:260px">
                <label for="${esc(inputId)}">Search</label>
                <input type="text" id="${esc(inputId)}" class="search-input-dark" placeholder="Search iFlow, parameter key, or value…" style="width:100%"/>
            </div>
        </div>`;
    }

    function applyConfigurationSearch(container, query) {
        const normalizedQuery = String(query || '').toLowerCase().trim();
        const sections = Array.from(container.querySelectorAll('.iflow-section'));

        sections.forEach(section => {
            const rows = Array.from(section.querySelectorAll('[data-config-search]'));
            let visibleRows = 0;

            rows.forEach(row => {
                const haystack = (row.dataset.configSearch || '').toLowerCase();
                const show = !normalizedQuery || haystack.includes(normalizedQuery);
                row.style.display = show ? '' : 'none';
                if (show) visibleRows++;
            });

            section.style.display = visibleRows > 0 ? '' : 'none';
        });
    }

    function wireConfigurationSearch(container, inputId) {
        const searchInput = container.querySelector(`#${CSS.escape(inputId)}`);
        if (!searchInput) return;
        searchInput.addEventListener('input', () => {
            applyConfigurationSearch(container, searchInput.value);
        });
    }

    function renderConfigurations(container, iflows) {
        const allConfigs = [];
        iflows.forEach(f => (f.configurations || []).forEach(c => allConfigs.push({ ...c, _iflow: f.name || f.id })));

        if (allConfigs.length === 0) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">⚙️</span><p>No external parameters found.</p></div>`;
            return;
        }

        const grouped = groupBy(allConfigs, '_iflow');
        let html = configurationSearchMarkup('configSearch');
        for (const [flowName, configs] of Object.entries(grouped)) {
            html += `<details class="iflow-section" open>
                <summary class="dash-section-title iflow-group-title">
                    <span class="iflow-group-title-text">${esc(flowName)}</span>
                    <span class="iflow-group-count">${configs.length} parameter${configs.length === 1 ? '' : 's'}</span>
                </summary>
                <div class="iflow-section-content">${configTable(configs, false)}</div>
            </details>`;
        }
        container.innerHTML = html;
        wireConfigurationSearch(container, 'configSearch');
    }

    // ═════════════════════════════════════════════
    // Shared table builders
    // ═════════════════════════════════════════════

    function mplTable(mpls, showFlowCol) {
        let html = `<div class="table-wrapper"><table>
            <thead><tr>
                <th>Status</th>
                ${showFlowCol ? '<th>Flow</th>' : ''}
                <th>Log Start</th><th>Log End</th><th>Sender</th><th>Receiver</th><th>Message GUID</th>
            </tr></thead><tbody>`;
        mpls.forEach(m => {
            html += `<tr>
                <td>${statusBadge(m.status)}</td>
                ${showFlowCol ? `<td class="flow-name-cell">${esc(m._iflow || m.integrationFlowName || '')}</td>` : ''}
                <td>${formatDate(m.logStart)}</td>
                <td>${formatDate(m.logEnd)}</td>
                <td>${esc(m.sender||'–')}</td>
                <td>${esc(m.receiver||'–')}</td>
                <td><span class="guid-cell">${esc(m.messageGuid||'')}</span></td>
            </tr>`;
        });
        html += `</tbody></table></div>`;
        return html;
    }

    function configTable(configs, showFlowCol) {
        let html = `<div class="table-wrapper"><table>
            <thead><tr>
                ${showFlowCol ? '<th>Flow</th>' : ''}
                <th>Parameter Key</th><th>Value</th>
            </tr></thead><tbody>`;
        configs.forEach(c => {
            const flow = c._iflow || '';
            const key = c.ParameterKey||c.parameterKey||c.key||'–';
            const val = c.ParameterValue||c.parameterValue||c.value||'';
            const cronDesc = describeCron(val);
            const valCell = cronDesc
                ? `<span class="cron-desc" title="${esc(val)}">${esc(cronDesc)}</span>`
                : `<span class="param-value">${esc(val)}</span>`;
            html += `<tr data-config-search="${esc([flow, key, val].join(' '))}">
                ${showFlowCol ? `<td class="flow-name-cell">${esc(flow)}</td>` : ''}
                <td><span class="param-key">${esc(key)}</span></td>
                <td>${valCell}</td>
            </tr>`;
        });
        html += `</tbody></table></div>`;
        return html;
    }

    // ── Cron expression translator ────────────────

    /**
     * Attempt to parse a cron expression and return a human-friendly description.
     * Supports 5-field Unix cron (min hour dom month dow) and
     * 6-7 field Quartz cron (sec min hour dom month dow [year]).
     * Returns null if the value does not look like a cron expression.
     */
    function describeCron(expr) {
        if (!expr) return null;
        // Extract --tz= timezone suffix if present, then strip all --flags before parsing
        const tzMatch = expr.match(/--tz=(\S+)/);
        const tz = tzMatch ? tzMatch[1] : null;
        const cleaned = expr.trim().replace(/\s+--\S+/g, '');
        const parts = cleaned.split(/\s+/);

        let min, hour, dom, month, dow;
        if (parts.length === 5) {
            [min, hour, dom, month, dow] = parts;
        } else if (parts.length === 6 || parts.length === 7) {
            // Quartz: sec min hour dom month dow [year]
            [, min, hour, dom, month, dow] = parts;
        } else {
            return null;
        }

        // Validate each field contains only valid cron characters
        const cronField = /^[\d*,/\-?LW#]+$/i;
        if (![min, hour, dom, month, dow].every(f => cronField.test(f))) return null;
        // Require at least one field to be a wildcard or numeric — reject pure-word strings
        const hasNumericOrWild = [min, hour, dom, month, dow].some(f => /[\d*?]/.test(f));
        if (!hasNumericOrWild) return null;

        const isWild = f => f === '*' || f === '?';

        const DOW_NAMES = {
            '0':'Sunday','1':'Monday','2':'Tuesday','3':'Wednesday','4':'Thursday','5':'Friday','6':'Saturday','7':'Sunday',
            'SUN':'Sunday','MON':'Monday','TUE':'Tuesday','WED':'Wednesday','THU':'Thursday','FRI':'Friday','SAT':'Saturday'
        };
        const MONTH_NAMES = {
            '1':'January','2':'February','3':'March','4':'April','5':'May','6':'June',
            '7':'July','8':'August','9':'September','10':'October','11':'November','12':'December',
            'JAN':'January','FEB':'February','MAR':'March','APR':'April','MAY':'May','JUN':'June',
            'JUL':'July','AUG':'August','SEP':'September','OCT':'October','NOV':'November','DEC':'December'
        };

        function ordinal(n) {
            const s = ['th','st','nd','rd'];
            const v = n % 100;
            return n + (s[(v - 20) % 10] || s[v] || s[0]);
        }

        function fmt12(hNum, mNum) {
            const ampm = hNum >= 12 ? 'PM' : 'AM';
            const h12 = hNum % 12 || 12;
            const mStr = String(mNum).padStart(2, '0');
            return `${h12}:${mStr} ${ampm}`;
        }

        const tzSuffix = tz ? ` (${tz})` : '';

        // ── Minute-level frequency ──
        // Match */n or N/n (e.g. 0/5 means every 5 minutes starting at :00)
        const minStep = min.match(/^(?:\*|\d+)\/(\d+)$/);
        if (minStep) {
            const n = parseInt(minStep[1], 10);
            return (n === 1 ? 'Every minute' : `Every ${n} minutes`) + tzSuffix;
        }

        // ── Hour-level frequency ──
        const hourStep = hour.match(/^(?:\*|\d+)\/(\d+)$/);
        if (hourStep) {
            const n = parseInt(hourStep[1], 10);
            let base = n === 1 ? 'Every hour' : `Every ${n} hours`;
            if (!isWild(min) && !min.includes('/')) {
                const mNum = parseInt(min, 10);
                if (!isNaN(mNum)) base += ` at :${String(mNum).padStart(2, '0')}`;
            }
            return base + tzSuffix;
        }

        // ── Build time string ──
        let timeStr = '';
        if (!isWild(hour) && !hour.includes('/') && !hour.includes('-')) {
            const mNum = (!isWild(min) && !min.includes('/') && !min.includes(',')) ? (parseInt(min, 10) || 0) : 0;
            if (hour.includes(',')) {
                const times = hour.split(',').map(h => {
                    const hNum = parseInt(h, 10);
                    return isNaN(hNum) ? null : fmt12(hNum, mNum);
                }).filter(Boolean);
                if (times.length) timeStr = `at ${times.join(', ')}`;
            } else {
                const hNum = parseInt(hour, 10);
                if (!isNaN(hNum)) timeStr = `at ${fmt12(hNum, mNum)}`;
            }
        }

        // ── Day-of-week string ──
        let dowStr = '';
        if (!isWild(dow)) {
            const u = dow.toUpperCase();
            if (u === '1-5' || u === 'MON-FRI') {
                dowStr = 'weekdays';
            } else if (u === '0,6' || u === '6,0' || u === 'SAT,SUN' || u === 'SUN,SAT') {
                dowStr = 'weekends';
            } else if (u.includes('-')) {
                const [f, t] = u.split('-');
                dowStr = `${DOW_NAMES[f] || f} to ${DOW_NAMES[t] || t}`;
            } else if (u.includes(',')) {
                dowStr = u.split(',').map(d => DOW_NAMES[d] || d).join(', ');
            } else {
                dowStr = DOW_NAMES[u] || `day ${dow}`;
            }
        }

        // ── Day-of-month string ──
        let domStr = '';
        if (!isWild(dom)) {
            if (dom === 'L') {
                domStr = 'the last day of the month';
            } else if (!dom.includes(',') && !dom.includes('-') && !dom.includes('/')) {
                const d = parseInt(dom, 10);
                if (!isNaN(d)) domStr = `the ${ordinal(d)} of the month`;
            }
        }

        // ── Month string ──
        let monthStr = '';
        if (!isWild(month)) {
            const u = month.toUpperCase();
            if (u.includes(',')) {
                monthStr = u.split(',').map(m => MONTH_NAMES[m] || m).join(', ');
            } else {
                monthStr = MONTH_NAMES[u] || month;
            }
        }

        // ── Compose ──
        let freq;
        if (dowStr && domStr) {
            freq = `Every ${dowStr}, on ${domStr}`;
        } else if (dowStr) {
            freq = `Every ${dowStr}`;
        } else if (monthStr && domStr) {
            freq = `Every year in ${monthStr}, on ${domStr}`;
        } else if (domStr) {
            freq = `Monthly on ${domStr}`;
        } else if (monthStr) {
            freq = `Every ${monthStr}`;
        } else {
            freq = 'Every day';
        }

        return (timeStr ? `${freq} ${timeStr}` : freq) + tzSuffix;
    }

    // ── ALL-environments MPLs ─────────────────────

    function renderMPLsAll(container, allEnvsData, { onRefresh, filters = {}, additionalFilters = [], showAiInsights = false } = {}) {
        // Aggregate MPLs from all envs, tagging each with _env
        let allMpls = [];
        Object.entries(allEnvsData).forEach(([env, { data, error }]) => {
            if (error || !data) return;
            data.forEach(f => (f.mpls || []).forEach(m => {
                allMpls.push({ ...m, _iflow: f.name || f.id, _env: env });
            }));
        });
        allMpls.sort((a, b) => cmpDate(b.logStart, a.logStart));
        const additionalFilterDefs = normalizeMplAdditionalFilterDefs(additionalFilters);
        const urlMessage = filters.message || filters.mplid || '';
        const urlMessageType = filters.messagetype || '';
        const urlAdditionalFilters = filters.additional || {};
        const urlTimeRange = filters.timerange || '1d';

        const statusOptions = [
            { value: '', label: 'All' },
            { value: 'COMPLETED', label: 'Completed' },
            { value: 'FAILED', label: 'Failed' },
            { value: 'PROCESSING', label: 'Processing' },
            { value: 'RETRY', label: 'Retry' },
            { value: 'ESCALATED', label: 'Escalated' },
            { value: 'DISCARDED', label: 'Discarded' }
        ];
        const statusOptionsHtml = statusOptions.map(opt =>
            `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`
        ).join('');


        let html = `
            <div class="filters-bar">
                <div class="filter-group">
                    <label for="mplStatusAll">Status</label>
                    <select id="mplStatusAll">${statusOptionsHtml}</select>
                </div>
                ${timeRangeFieldHtml('All', urlTimeRange, filters.from, filters.to)}
                <div class="filter-group">
                    <label for="mplEnvFilter">Environment</label>
                    <select id="mplEnvFilter">
                        <option value="">All</option>
                        ${Object.keys(allEnvsData).map(e => `<option value="${esc(e)}">${esc(e)}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="filters-bar" style="margin-top:-8px; padding-top:8px; border-top:1px solid var(--color-border)">
                <div class="filter-group">
                    <label for="mplFilterGuidAll">MPL ID</label>
                    <input type="text" id="mplFilterGuidAll" class="search-input-dark" placeholder="Message GUID…" style="width:160px" value="${esc(urlMessage)}"/>
                </div>
                <div class="filter-group">
                    <label for="mplFilterMessageTypeAll">Message Type</label>
                    <input type="text" id="mplFilterMessageTypeAll" class="search-input-dark" placeholder="SAP_MessageType…" style="width:140px" value="${esc(urlMessageType)}"/>
                </div>
                ${renderAdditionalMplFilterInputs(additionalFilterDefs, urlAdditionalFilters, 'All')}
            </div>`;

        if (allMpls.length === 0) {
            html += `<div class="empty-state"><span class="empty-state-icon">📭</span><p>No messages found across any environment.</p></div>`;
        } else {
            html += mplTableExpandableAll(allMpls, additionalFilters);
        }

        container.innerHTML = html;

        wireExpandableRows(container, null, showAiInsights);

        // Client-side filters
        const filterGuid = container.querySelector('#mplFilterGuidAll');
        const filterMessageType = container.querySelector('#mplFilterMessageTypeAll');
        const additionalFilterInputs = Object.fromEntries(additionalFilterDefs.map(def => [
            def.slug,
            container.querySelector(`#mplFilter${CSS.escape(def.slug)}All`)
        ]));
        const statusSelect = container.querySelector('#mplStatusAll');
        const envSelect = container.querySelector('#mplEnvFilter');

        function applyFilters() {
            const fGuid   = (filterGuid ? filterGuid.value : '').toLowerCase().trim();
            const fMessageType = (filterMessageType ? filterMessageType.value : '').toLowerCase().trim();
            const fAdditional = Object.fromEntries(additionalFilterDefs.map(def => [
                def.slug,
                (additionalFilterInputs[def.slug] ? additionalFilterInputs[def.slug].value : '').toLowerCase().trim()
            ]));
            const fStatus = (statusSelect ? statusSelect.value : '').toUpperCase();
            const fEnv    = (envSelect ? envSelect.value : '');

            container.querySelectorAll('.mpl-row').forEach(row => {
                const guid       = (row.dataset.guid || '').toLowerCase();
                const messageType = (row.dataset.messagetype || '').toLowerCase();
                const status     = (row.dataset.status || '').toUpperCase();
                const rowEnv     = row.dataset.env || '';

                const matchGuid   = !fGuid   || guid.includes(fGuid);
                const matchMessageType = !fMessageType || messageType.includes(fMessageType);
                const matchAdditional = additionalFilterDefs.every(def => {
                    const currentFilter = fAdditional[def.slug];
                    if (!currentFilter) return true;
                    const rowValue = (row.getAttribute(`data-filter-${def.slug}`) || '').toLowerCase();
                    return rowValue.includes(currentFilter);
                });
                const matchStatus = !fStatus || status === fStatus;
                const matchEnv    = !fEnv    || rowEnv === fEnv;

                const show = matchGuid && matchMessageType && matchAdditional && matchStatus && matchEnv;
                row.style.display = show ? '' : 'none';
                const detailRow = container.querySelector(`#detail-${CSS.escape(row.dataset.guid)}`);
                if (detailRow && !show) detailRow.style.display = 'none';
            });
        }

        [filterGuid, filterMessageType, ...Object.values(additionalFilterInputs), statusSelect, envSelect].forEach(el => {
            if (el) el.addEventListener('input', applyFilters);
            if (el) el.addEventListener('change', applyFilters);
        });

        wireTimeRangeField(container, 'All', (range) => {
            if (onRefresh) onRefresh(range);
        });

        if (urlMessage || urlMessageType || Object.values(urlAdditionalFilters).some(Boolean)) {
            applyFilters();
        }

        autoExpandSingleMplRow(container);
    }

    /** MPL table with expandable rows and an Environment column */
    function mplTableExpandableAll(mpls, additionalFilters = []) {
        const additionalFilterDefs = normalizeMplAdditionalFilterDefs(additionalFilters);
        let html = `<div class="table-wrapper"><table class="mpl-table">
            <thead><tr>
                <th></th>
                <th>Status</th>
                <th>Environment</th>
                <th>Flow</th>
                <th>Log Start</th>
                <th>Log End</th>
                <th>Sender</th>
                <th>Receiver</th>
                <th>Message GUID</th>
            </tr></thead><tbody>`;
        mpls.forEach(m => {
            const guid = m.messageGuid || '';
            const ch = m.customHeaders || {};
            const messageType = getCustomHeaderValue(ch, 'SAP_MessageType') || getCustomHeaderValue(ch, 'SAPMessageType');
            const envId = m._env || '';
            const additionalFilterAttrs = additionalFilterDefs.map(def => ` data-filter-${esc(def.slug)}="${esc(getCustomHeaderValue(ch, def.name))}"`).join('');
            html += `<tr class="mpl-row" data-guid="${esc(guid)}" data-iflow="${esc(m._iflow || m.integrationFlowName || '')}" data-status="${esc(m.status || '')}" data-env="${esc(envId)}" data-messagetype="${esc(messageType)}"${additionalFilterAttrs}>
                <td class="expand-toggle" title="Click to expand">▶</td>
                <td>${statusBadge(m.status)}</td>
                <td><span class="env-badge" style="${environmentStyleAttr(envId, 'color')}">${esc(envId)}</span></td>
                <td class="flow-name-cell">${esc(m._iflow || m.integrationFlowName || '')}</td>
                <td>${formatDate(m.logStart)}</td>
                <td>${formatDate(m.logEnd)}</td>
                <td>${esc(m.sender||'–')}</td>
                <td>${esc(m.receiver||'–')}</td>
                <td><span class="guid-cell">${esc(guid)}</span></td>
            </tr>`;
            html += `<tr class="mpl-detail-row" id="detail-${esc(guid)}" style="display:none">
                <td colspan="9">
                    <div class="mpl-detail-content">
                        <div class="mpl-detail-loading"><div class="inline-spinner"></div> Loading details…</div>
                    </div>
                </td>
            </tr>`;
        });
        html += `</tbody></table></div>`;
        return html;
    }

    // ── ALL-environments Overview ─────────────────

    function renderOverviewAll(container, allEnvsData, { showHealth = true } = {}) {
        const envIds = Object.keys(allEnvsData);
        const fleet = buildFleetHealth(
            envIds.map(env => ({ id: env, configured: true })),
            allEnvsData
        );

        // Per-environment status cards
        let html = showHealth ? fleetHealthMarkup(fleet) : '';
        html += '<div class="all-env-grid">';
        envIds.forEach(env => {
            const { data, error } = allEnvsData[env];
            const envHeaderStyle = environmentStyleAttr(env);

            if (error) {
                html += `<div class="all-env-card">
                    <div class="all-env-card-header" style="${envHeaderStyle}">${esc(env)}</div>
                    <div class="all-env-card-body">
                        <span class="all-env-error">${esc(error)}</span>
                    </div>
                </div>`;
                return;
            }

            const counts = { COMPLETED: 0, FAILED: 0, PROCESSING: 0, OTHER: 0 };
            (data || []).forEach(f => (f.mpls || []).forEach(m => {
                const s = (m.status || '').toUpperCase();
                if (counts.hasOwnProperty(s)) counts[s]++; else counts.OTHER++;
            }));

            const mainIflow = (data || []).find(f => (f.name || f.id || '').toUpperCase().includes('MAIN')) || (data || [])[0];
            const mainStatus = mainIflow && mainIflow.runtime ? (mainIflow.runtime.Status || mainIflow.runtime.status || '') : '';
            const isMainDeployed = ['STARTED', 'DEPLOYED'].includes(mainStatus.toUpperCase());

            html += `<div class="all-env-card">
                <div class="all-env-card-header" style="${envHeaderStyle}">${esc(env)}</div>
                <div class="all-env-card-body">
                    <div class="all-env-deploy-status">${mainDeployIcon(isMainDeployed)}</div>
                    <div class="all-env-counts">
                        <span class="all-count-chip success">${counts.COMPLETED} completed</span>
                        <span class="all-count-chip error">${counts.FAILED} failed</span>
                        ${counts.PROCESSING > 0 ? `<span class="all-count-chip warning">${counts.PROCESSING} processing</span>` : ''}
                    </div>
                </div>
            </div>`;
        });
        html += '</div>';

        // Artifact deployment comparison table
        const allFlowNames = [];
        const seenFlows = new Set();
        envIds.forEach(env => {
            ((allEnvsData[env] && allEnvsData[env].data) || []).forEach(f => {
                const name = f.name || f.id || '';
                if (!seenFlows.has(name)) { seenFlows.add(name); allFlowNames.push(name); }
            });
        });

        if (allFlowNames.length > 0) {
            html += '<h3 class="dash-section-title" style="margin-top:28px">Artifact Deployment Comparison</h3>';
            html += '<div class="table-wrapper"><table class="comparison-table"><thead><tr>';
            html += '<th>Artifact</th>';
            envIds.forEach(env => html += `<th class="env-col-header" style="${environmentStyleAttr(env, 'color')}">${esc(env)}</th>`);
            html += '</tr></thead><tbody>';

            allFlowNames.forEach(flowName => {
                html += `<tr><td class="param-key">${esc(flowName)}</td>`;
                envIds.forEach(env => {
                    const envData = allEnvsData[env];
                    if (!envData || envData.error) {
                        html += `<td><span class="param-missing-cell">N/A</span></td>`;
                        return;
                    }
                    const iflow = (envData.data || []).find(f => (f.name || f.id || '') === flowName);
                    if (!iflow) {
                        html += `<td><span style="color:var(--color-text-light)">–</span></td>`;
                        return;
                    }
                    const st = iflow.runtime ? (iflow.runtime.Status || iflow.runtime.status || '') : '';
                    const ver = iflow.runtime ? (iflow.runtime.Version || iflow.runtime.version || '–') : '–';
                    html += `<td>${deployBadge(st)}<span class="ver-label">v${esc(ver)}</span></td>`;
                });
                html += '</tr>';
            });

            html += '</tbody></table></div>';
        }

        container.innerHTML = html;
    }

    // ── ALL-environments Configurations ──────────

    function renderConfigurationsAll(container, allEnvsData) {
        const envIds = Object.keys(allEnvsData);

        // Build structure: { iflowName: { paramKey: { DEV: val, TEST: val, ... } } }
        const byIflow = {};
        envIds.forEach(env => {
            const { data, error } = allEnvsData[env];
            if (error || !data) return;
            data.forEach(f => {
                const flowName = f.name || f.id || '';
                if (!byIflow[flowName]) byIflow[flowName] = {};
                (f.configurations || []).forEach(c => {
                    const key = c.ParameterKey || c.parameterKey || c.key || '';
                    const val = c.ParameterValue || c.parameterValue || c.value || '';
                    if (!byIflow[flowName][key]) byIflow[flowName][key] = {};
                    byIflow[flowName][key][env] = val;
                });
            });
        });

        if (Object.keys(byIflow).length === 0) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">⚙️</span><p>No external parameters found.</p></div>`;
            return;
        }

        let html = configurationSearchMarkup('configSearchAll');
        for (const [flowName, params] of Object.entries(byIflow)) {
            const paramCount = Object.keys(params).length;
            html += `<details class="iflow-section" open>
                <summary class="dash-section-title iflow-group-title">
                    <span class="iflow-group-title-text">${esc(flowName)}</span>
                    <span class="iflow-group-count">${paramCount} parameter${paramCount === 1 ? '' : 's'}</span>
                </summary>`;
            html += '<div class="iflow-section-content">';
            html += '<div class="table-wrapper"><table class="comparison-table"><thead><tr>';
            html += '<th>Parameter Key</th>';
            envIds.forEach(env => html += `<th class="env-col-header" style="${environmentStyleAttr(env, 'color')}">${esc(env)}</th>`);
            html += '</tr></thead><tbody>';

            for (const [paramKey, envValues] of Object.entries(params)) {
                // Highlight rows where not all envs have the same value
                const vals = envIds.map(env => envValues[env] !== undefined ? envValues[env] : null);
                const defined = vals.filter(v => v !== null);
                const allSame = defined.length > 0 && defined.every(v => v === defined[0]);
                const searchableValues = envIds
                    .map(env => envValues[env] !== undefined ? envValues[env] : '')
                    .filter(Boolean)
                    .join(' ');

                html += `<tr class="${allSame ? '' : 'param-differs'}" data-config-search="${esc([flowName, paramKey, searchableValues].join(' '))}">`;
                html += `<td><span class="param-key">${esc(paramKey)}</span></td>`;
                envIds.forEach(env => {
                    if (allEnvsData[env] && allEnvsData[env].error) {
                        html += `<td><span class="param-missing-cell">N/A</span></td>`;
                        return;
                    }
                    const val = envValues[env];
                    if (val === undefined) {
                        html += `<td><span class="param-missing-cell">–</span></td>`;
                        return;
                    }
                    const cronDesc = describeCron(val);
                    const valHtml = cronDesc
                        ? `<span class="cron-desc" title="${esc(val)}">${esc(cronDesc)}</span>`
                        : `<span class="param-value">${esc(val)}</span>`;
                    html += `<td>${valHtml}</td>`;
                });
                html += '</tr>';
            }

            html += '</tbody></table></div>';
            html += '</div></details>';
        }

        container.innerHTML = html;
        wireConfigurationSearch(container, 'configSearchAll');
    }

    // ── Utility ──────────────────────────────────

    function cmpDate(a, b) {
        return parseTs(a) - parseTs(b);
    }

    // ── Time range control (presets + custom date/time range) ──

    const TIME_RANGE_OPTIONS = [
        { value: '1d', label: 'Last Day' },
        { value: '', label: 'All time' },
        { value: '5m', label: 'Last 5m' },
        { value: '1h', label: 'Last Hour' },
        { value: '1w', label: 'Last Week' },
        { value: '1M', label: 'Last Month' },
        { value: 'custom', label: 'Custom range…' }
    ];

    /** ISO string → value for <input type="datetime-local"> (local time, minutes). */
    function isoToLocalInput(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    /** <input type="datetime-local"> value (local time) → ISO string, or ''. */
    function localInputToIso(value) {
        if (!value) return '';
        const d = new Date(value);
        return isNaN(d.getTime()) ? '' : d.toISOString();
    }

    function timeRangeFieldHtml(suffix, selected, from, to) {
        const isCustom = selected === 'custom';
        const optionsHtml = TIME_RANGE_OPTIONS.map(opt =>
            `<option value="${esc(opt.value)}"${selected === opt.value ? ' selected' : ''}>${esc(opt.label)}</option>`
        ).join('');
        return `
                <div class="filter-group">
                    <label for="mplTimeRange${suffix}">Time range</label>
                    <select id="mplTimeRange${suffix}">${optionsHtml}</select>
                </div>
                <div class="filter-group custom-range" id="mplCustomRange${suffix}"${isCustom ? '' : ' hidden'}>
                    <label for="mplFrom${suffix}">From</label>
                    <input type="datetime-local" id="mplFrom${suffix}" class="search-input-dark" value="${esc(isoToLocalInput(from))}"/>
                    <label for="mplTo${suffix}">To</label>
                    <input type="datetime-local" id="mplTo${suffix}" class="search-input-dark" value="${esc(isoToLocalInput(to))}"/>
                    <button type="button" class="btn btn-outline btn-sm" id="mplRangeApply${suffix}">Apply</button>
                    <span class="custom-range-error" id="mplRangeError${suffix}" role="alert"></span>
                </div>`;
    }

    /**
     * Read the time range control. Returns { timerange, dateFrom, dateTo, from, to }
     * plus `error` when a custom range is incomplete or inverted.
     */
    function readTimeRange(container, suffix) {
        const select = container.querySelector(`#mplTimeRange${suffix}`);
        const timerange = select ? select.value : '';
        if (timerange !== 'custom') {
            return { timerange, dateFrom: timeRangeToDateFrom(timerange), dateTo: '', from: '', to: '' };
        }
        const fromInput = container.querySelector(`#mplFrom${suffix}`);
        const toInput = container.querySelector(`#mplTo${suffix}`);
        const from = localInputToIso(fromInput ? fromInput.value : '');
        const to = localInputToIso(toInput ? toInput.value : '');
        let error = '';
        if (!from && !to) error = 'Pick a start and/or end date.';
        else if (from && to && from > to) error = '"From" must be before "To".';
        return { timerange, dateFrom: from, dateTo: to, from, to, error };
    }

    /** Millisecond bounds for client-side filtering (0 = open-ended). */
    function timeRangeBounds(range) {
        if (range.error) return { fromMs: 0, toMs: 0 };
        return {
            fromMs: range.dateFrom ? new Date(range.dateFrom).getTime() : 0,
            toMs: range.dateTo ? new Date(range.dateTo).getTime() : 0
        };
    }

    /**
     * Presets apply immediately; "Custom range…" reveals From/To and waits for Apply.
     * onApply receives the readTimeRange() result.
     */
    function wireTimeRangeField(container, suffix, onApply) {
        const select = container.querySelector(`#mplTimeRange${suffix}`);
        const panel = container.querySelector(`#mplCustomRange${suffix}`);
        const apply = container.querySelector(`#mplRangeApply${suffix}`);
        const errorEl = container.querySelector(`#mplRangeError${suffix}`);
        if (!select) return;

        select.addEventListener('change', () => {
            const isCustom = select.value === 'custom';
            if (panel) panel.hidden = !isCustom;
            if (errorEl) errorEl.textContent = '';
            if (isCustom) {
                const fromInput = container.querySelector(`#mplFrom${suffix}`);
                if (fromInput && !fromInput.value) fromInput.focus();
                return;
            }
            onApply(readTimeRange(container, suffix));
        });

        if (apply) {
            apply.addEventListener('click', () => {
                const range = readTimeRange(container, suffix);
                if (errorEl) errorEl.textContent = range.error || '';
                if (!range.error) onApply(range);
            });
        }
    }

    /** Convert a time-range key (e.g. '5m', '1h', '1w', '1M') to an ISO date string for the cutoff, or '' for no filter */
    function timeRangeToDateFrom(range) {
        if (!range) return '';
        const now = Date.now();
        const offsets = { '5m': 5 * 60 * 1000, '1h': 60 * 60 * 1000, '1d': 24 * 60 * 60 * 1000, '1w': 7 * 24 * 60 * 60 * 1000, '1M': 30 * 24 * 60 * 60 * 1000 };
        const ms = offsets[range];
        if (!ms) return '';
        return new Date(now - ms).toISOString();
    }
    function parseTs(raw) {
        if (!raw) return 0;
        const m = String(raw).match(/Date\((\d+)\)/);
        if (m) return parseInt(m[1], 10);
        const d = new Date(raw);
        return isNaN(d.getTime()) ? 0 : d.getTime();
    }

    function groupBy(arr, key) {
        const map = {};
        arr.forEach(item => {
            const k = item[key] || '(unknown)';
            if (!map[k]) map[k] = [];
            map[k].push(item);
        });
        return map;
    }

    // ── Public API ───────────────────────────────

    return {
        stripHtml,
        renderBreadcrumb,
        renderPackageList,
        renderEnvironmentHealthDashboard,
        renderEnvironmentTiles,
        renderOverview,
        renderOverviewAll,
        renderConfiguredUrls,
        renderConfiguredUrlsAll,
        renderMPLs,
        renderMPLsAll,
        renderConfigurations,
        renderConfigurationsAll,
        escapeHtml: esc,
        formatDate,
        statusBadge,
        sectionLabel
    };
})();
