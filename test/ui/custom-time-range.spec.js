const { test, expect } = require('@playwright/test');

// CPI-backed endpoints are mocked in the browser; /api/health and
// /api/environments come from the real test server (fake DEV/TEST tenants).
async function mockPackage(page, summaryRequests) {
    await page.route('**/api/DEV/resolve-package/**', route =>
        route.fulfill({ json: { packageId: 'P1', packageName: 'SomeFlow' } }));
    await page.route('**/api/DEV/package/P1/summary**', route => {
        summaryRequests.push(new URL(route.request().url()));
        route.fulfill({ json: [{
            id: 'IF1', name: 'IF1', version: '1.0',
            runtime: { status: 'STARTED' }, configurations: [],
            mpls: [{ messageGuid: 'G1', status: 'FAILED', logStart: `/Date(${Date.now()})/`, integrationFlowName: 'IF1' }]
        }] });
    });
    await page.route('**/api/DEV/package/P1', route => route.fulfill({ json: {} }));
}

test('custom range: pick dates, apply, server gets dateFrom/dateTo and URL keeps them', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    const summaryRequests = [];
    await mockPackage(page, summaryRequests);

    await page.goto('/?package=SomeFlow&env=DEV&section=mpls');
    const select = page.locator('#mplTimeRange');
    await expect(select).toBeVisible();
    await expect(page.locator('#mplCustomRange')).toBeHidden();

    const before = summaryRequests.length;
    await select.selectOption('custom');
    await expect(page.locator('#mplCustomRange')).toBeVisible();
    expect(summaryRequests.length, 'choosing "Custom range…" alone must not reload').toBe(before);

    // Inverted range → inline error, no request.
    await page.locator('#mplFrom').fill('2026-03-02T10:00');
    await page.locator('#mplTo').fill('2026-03-01T10:00');
    await page.locator('#mplRangeApply').click();
    await expect(page.locator('#mplRangeError')).toContainText('before');
    expect(summaryRequests.length).toBe(before);

    // Valid range → request with both bounds.
    await page.locator('#mplTo').fill('2026-03-03T18:30');
    await page.locator('#mplRangeApply').click();
    await expect.poll(() => summaryRequests.length).toBeGreaterThan(before);
    const last = summaryRequests[summaryRequests.length - 1];
    const expectedFrom = await page.evaluate(() => new Date('2026-03-02T10:00').toISOString());
    const expectedTo = await page.evaluate(() => new Date('2026-03-03T18:30').toISOString());
    expect(last.searchParams.get('dateFrom')).toBe(expectedFrom);
    expect(last.searchParams.get('dateTo')).toBe(expectedTo);

    // Regression: the refreshed rows must replace the spinner (the loading panel
    // used to be redrawn over the freshly rendered Messages panel).
    await expect(page.locator('.mpl-row')).toHaveCount(1);
    await expect(page.getByText('Refreshing Messages')).toHaveCount(0);

    const url = new URL(page.url());
    expect(url.searchParams.get('timerange')).toBe('custom');
    expect(url.searchParams.get('from')).toBe(expectedFrom);
    expect(url.searchParams.get('to')).toBe(expectedTo);
    expect(pageErrors).toEqual([]);
});

test('custom range from a shared URL is restored and sent on first load', async ({ page }) => {
    const summaryRequests = [];
    await mockPackage(page, summaryRequests);
    const from = '2026-03-02T09:00:00.000Z';
    const to = '2026-03-02T21:00:00.000Z';

    await page.goto(`/?package=SomeFlow&env=DEV&section=mpls&timerange=custom&from=${from}&to=${to}`);
    await expect(page.locator('#mplCustomRange')).toBeVisible();
    await expect(page.locator('#mplTimeRange')).toHaveValue('custom');
    const fromValue = await page.locator('#mplFrom').inputValue();
    expect(await page.evaluate(v => new Date(v).toISOString(), fromValue)).toBe(from);

    const first = summaryRequests.find(u => u.searchParams.get('dateTo'));
    expect(first, 'initial load must use the custom bounds').toBeTruthy();
    expect(first.searchParams.get('dateFrom')).toBe(from);
    expect(first.searchParams.get('dateTo')).toBe(to);
});
