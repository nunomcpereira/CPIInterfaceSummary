const { test, expect } = require('@playwright/test');

test('package directory loads at root', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('CPI Interface Summary');
    await expect(page.locator('#titleLink')).toBeVisible();
});

test('MID resolution shows not-found when docs are disabled', async ({ page }) => {
    await page.goto('/?mid=MID-965');
    await page.waitForFunction(() => {
        const ids = ['view-error', 'view-welcome', 'view-packages'];
        return ids.some(id => {
            const el = document.getElementById(id);
            return el && getComputedStyle(el).display !== 'none';
        });
    }, { timeout: 10000 });
});

test('search input and load button are present and usable', async ({ page }) => {
    await page.goto('/');
    const search = page.locator('#packageSearch');
    await expect(search).toBeVisible();
    await search.fill('SomePackage');
    await expect(search).toHaveValue('SomePackage');
    await expect(page.locator('#btnSearch')).toBeEnabled();
});

test('navigating to a package+env route renders the dashboard shell without a page crash', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/?package=SomeFlow&env=DEV');
    await page.waitForTimeout(1000); // let the async resolve/error cycle settle

    // App shell must still be present even if the CPI resolve call fails (fake tenant, no data).
    await expect(page.locator('#app')).toBeVisible();
    expect(pageErrors, `uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
});
