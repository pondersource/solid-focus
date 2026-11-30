const { test, expect } = require('@playwright/test');
const { origin, username, password } = require('./remotestorage-server.cjs');

test.skip(!process.env.FOCUS_ARMADIETTO_MODULE, 'Requires the Armadietto acceptance fixture');

async function connect(page, baseURL) {
    if (process.env.ACCEPTANCE_URL) {
        await page.context().grantPermissions(['local-network-access'], { origin: new URL(baseURL).origin });
    }
    await page.goto(baseURL);
    await page.getByRole('button', { name: 'Log in', exact: true }).first().click();
    await page.getByRole('button', { name: 'Connect storage', exact: true }).click();
    await page.locator('.rs-choose-rs').click();
    await page.locator('[name="rs-user-address"]').fill(username + '@' + new URL(origin).host);
    await page.locator('.rs-connect').click();
    await expect(page).toHaveURL(url => url.origin === origin && url.pathname.startsWith('/oauth/'));
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Allow', exact: true }).click();

    await expect(page).toHaveURL(url => url.origin === new URL(baseURL).origin);
    await expect.poll(() => page.evaluate(() => {
        const rs = window.ponderStorage?.rs;
        return rs?.connected ? rs.backend : null;
    })).toBe('remotestorage');
}

async function findSavedTask(page, title) {
    return page.evaluate(async expectedTitle => {
        const { remote } = window.ponderStorage.rs;
        const directory = '/tasks/_rs/resources/';
        const listing = await remote.get(directory);
        if (listing.statusCode !== 200) return { url: null };

        for (const key of Object.keys(listing.body).filter(key => !key.endsWith('/'))) {
            const path = directory + key;
            const response = await remote.get(path);
            const body = response.body instanceof ArrayBuffer ? new TextDecoder().decode(response.body) : response.body;
            if (response.statusCode === 200 && JSON.stringify(body ?? {}).includes(expectedTitle)) {
                return { url: remote.href.replace(/\/$/, '') + path };
            }
        }
        return { url: null };
    }, title);
}

test('remoteStorage account writes a task and recovers it in a fresh browser', async ({
    page, browser, baseURL, request,
}) => {
    await connect(page, baseURL);
    const title = 'Task saved to remoteStorage';
    const task = page.getByRole('textbox', { name: 'Task name' });
    await task.fill(title);
    await task.press('Enter');
    await expect(page.getByText(title, { exact: true })).toBeVisible();

    // The wire client reads the provider directly, bypassing the app's IndexedDB cache.
    let saved;
    await expect.poll(async () => {
        saved = await findSavedTask(page, title);
        return saved;
    }, { timeout: 20_000, message: 'Find the task document on the remoteStorage server' })
        .toMatchObject({ url: expect.stringContaining(origin + '/storage/' + username + '/tasks/') });
    const anonymous = await request.get(saved.url);
    expect([401, 403]).toContain(anonymous.status());

    await page.reload();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await expect(page.getByText(/is not a valid webId/i)).toHaveCount(0);

    const fresh = await browser.newContext();
    try {
        const second = await fresh.newPage();
        await connect(second, baseURL);
        await expect(second.getByText(title, { exact: true })).toBeVisible({ timeout: 30_000 });
    } finally {
        await fresh.close();
    }
});
