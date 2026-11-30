const { test, expect } = require('@playwright/test');
const { origin, username, password } = require('./remotestorage-server.cjs');

test.skip(!process.env.FOCUS_ARMADIETTO_MODULE, 'Requires the Armadietto acceptance fixture');

async function connect(page, baseURL) {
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
        const { api, rs: { remote } } = window.ponderStorage;
        const directory = '/tasks/_rs/resources/';
        const listing = await remote.get(directory);
        const remoteRecords = await Promise.all(Object.keys(listing.body || {}).filter(key => !key.endsWith('/')).map(async key => {
            const path = directory + key;
            const response = await remote.get(path);
            const body = response.body instanceof ArrayBuffer ? new TextDecoder().decode(response.body) : response.body;
            const text = typeof body === 'string' ? body : JSON.stringify(body ?? {});
            let resourceUrl;
            try { resourceUrl = JSON.parse(text).url; } catch {}
            return { path, status: response.statusCode, task: text.includes(expectedTitle), resourceUrl };
        }));
        const record = remoteRecords.find(({ status, task }) => status === 200 && task);
        if (record) return { url: remote.href.replace(/\/$/, '') + record.path };

        // Diagnostic values come only from this disposable test account.
        const local = api.resources ? await api.resources.urls() : [];
        const localTask = (await Promise.all(local.map(url => api.resources.get(url))))
            .some(value => JSON.stringify(value ?? {}).includes(expectedTitle));
        const globals = document.querySelector('[data-v-app]')?.__vue_app__?.config.globalProperties;
        return {
            storage: {
                connected: window.ponderStorage.rs.connected,
                user: globals?.$solid?.user?.webId,
                loggedIn: globals?.$solid?.isLoggedIn(),
                cloudReady: globals?.$cloud?.ready,
                cloudSyncing: globals?.$cloud?.syncing,
                cloudStatus: globals?.$cloud?.status,
                cloudError: globals?.$cloud?.syncError && String(globals.$cloud.syncError),
                dirtyModels: Object.keys(globals?.$cloud?.localModelUpdates || {}),
                alerts: [...document.querySelectorAll('#storage-widget [role="alert"]')].map(node => node.textContent),
            },
            listing: listing.statusCode, localCount: local.length, localTask, remoteRecords,
        };
    }, title);
}

test('remoteStorage account writes a task and recovers it in a fresh browser', async ({
    page, browser, baseURL, request,
}) => {
    const appErrors = [];
    page.on('pageerror', error => appErrors.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error' || message.type() === 'warning') appErrors.push(message.text());
    });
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
        return saved.url ? saved : { ...saved, appErrors: appErrors.slice(-12) };
    }, { timeout: 20_000, message: 'Find the task document on the remoteStorage server' })
        .toMatchObject({ url: expect.stringMatching(/\/storage\/focus-test\/tasks\//) });
    const anonymous = await request.get(saved.url);
    expect([401, 403]).toContain(anonymous.status());

    const fresh = await browser.newContext();
    try {
        const second = await fresh.newPage();
        await connect(second, baseURL);
        await expect(second.getByText(title, { exact: true })).toBeVisible({ timeout: 30_000 });
    } finally {
        await fresh.close();
    }
});
