// Run in the Atomic Server browser/e2e/tests directory against its local IAP stack.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { expect, test } from './fixtures';
import { enableIntegrationDiscovery } from './integration-settings-utils';
import { before, waitForDriveSettled, waitForSynced } from './test-utils';

const catalog = 'https://focus.pondersource.com/atomic/test-catalog.json';
const moduleUrl = new URL('focus-0.2.1.js', catalog).href;
const core = 'https://atomicdata.dev/properties/';
const integration = 'https://atomicdata.dev/integrations/properties/';

test('installs the original Focus UI and reopens tasks from the same Atomic drive', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const path = process.env.FOCUS_ATOMIC_BUNDLE;
    if (!path) throw new Error('Set FOCUS_ATOMIC_BUNDLE to the built Focus ES module.');

    const bundle = await readFile(path);
    const integrity = 'sha384-' + createHash('sha384').update(bundle).digest('base64');
    let bundleRequests = 0;
    await page.route(catalog, route => route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: [{
            [core + 'isA']: ['https://atomicdata.dev/integrations/classes/PluginCatalogEntry'],
            [core + 'shortname']: 'focus',
            [core + 'name']: 'Focus',
            [integration + 'enabled']: true,
            [integration + 'experimental']: false,
            [integration + 'version']: '0.2.1',
            [integration + 'app-module']: moduleUrl,
            [integration + 'app-module-integrity']: integrity,
            [integration + 'app-row-name']: 'Task',
            [integration + 'app-row-name-plural']: 'Tasks',
        }],
    }));
    await page.route(moduleUrl, route => {
        bundleRequests++;
        return route.fulfill({
            headers: { 'access-control-allow-origin': '*' },
            contentType: 'text/javascript',
            body: bundle,
        });
    });
    await page.addInitScript(url => {
        if (window === window.top) localStorage.setItem('marketplaces', JSON.stringify([url]));
    }, catalog);
    await before({ page }, testInfo);
    await waitForSynced(page);
    await waitForDriveSettled(page);
    await enableIntegrationDiscovery(page);
    await page.goto(new URL('/app/apps', page.url()).href);
    await page.getByRole('button', { name: 'Install Focus' }).click();

    const frame = page.locator('iframe[title="App"]:visible');
    const focus = frame.contentFrame();
    await expect(focus.getByText('Add your first task to the current drive.')).toBeVisible({ timeout: 45_000 });
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-modals');
    expect(await focus.locator('html').evaluate(() => window.origin)).toBe('null');
    expect(bundleRequests).toBe(1);

    await expect(focus.getByRole('button', { name: /connect account|app key/i })).toHaveCount(0);
    await focus.getByRole('textbox', { name: 'Task name', exact: true }).fill('First drive task');
    await focus.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(focus.getByRole('checkbox', { name: 'First drive task' })).toBeVisible();
    await waitForSynced(page);

    await page.reload();
    await expect(focus.getByRole('checkbox', { name: 'First drive task' })).toBeVisible({ timeout: 45_000 });
    await focus.getByRole('checkbox', { name: 'First drive task' }).check();
    await waitForSynced(page);

    await page.reload();
    await focus.getByRole('button', { name: 'Show completed', exact: true }).click();
    await expect(focus.getByRole('checkbox', { name: 'First drive task' })).toBeChecked();
    expect(bundleRequests).toBe(1);
});
