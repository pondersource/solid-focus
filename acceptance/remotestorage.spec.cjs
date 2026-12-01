const { test, expect } = require('@playwright/test');
const { origin, username, password } = require('./remotestorage-server.cjs');

test.skip(!process.env.FOCUS_ARMADIETTO_MODULE, 'Requires the Armadietto acceptance fixture');

async function expectConnected(page) {
    await expect.poll(() => page.evaluate(() => {
        const rs = window.ponderStorage?.rs;
        return rs?.connected ? rs.backend : null;
    })).toBe('remotestorage');
}

async function connect(page, baseURL) {
    if (process.env.ACCEPTANCE_URL) {
        await page.context().grantPermissions(['local-network-access'], { origin: new URL(baseURL).origin });
    }

    await page.goto(baseURL);
    const login = page.getByRole('button', { name: 'Log in', exact: true }).first();
    const configuration = page.getByRole('button', { name: 'Configuration', exact: true });

    await expect(login.or(configuration)).toBeVisible();
    if (await login.isVisible()) {
        await login.click();
        await page.getByRole('button', { name: 'Connect storage', exact: true }).click();
    } else {
        await configuration.click();
        await page.getByText('Connect account', { exact: true }).click();
    }

    await page.locator('.rs-choose-rs').click();
    await page.locator('[name="rs-user-address"]').fill(username + '@' + new URL(origin).host);
    await page.locator('.rs-connect').click();
    await expect(page).toHaveURL(url => url.origin === origin && url.pathname.startsWith('/oauth/'));
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Allow', exact: true }).click();

    await expect(page).toHaveURL(url => url.origin === new URL(baseURL).origin);
    await expectConnected(page);
}

async function disconnect(page) {
    await expect(page.getByText('Online', { exact: true })).toHaveCount(1, { timeout: 20_000 });
    await page.getByRole('button', { name: 'Open account', exact: true }).click();
    await page.getByRole('button', { name: 'Log out', exact: true }).click({ timeout: 10_000 });
    await page.getByRole('dialog').or(page.getByRole('alertdialog'))
        .filter({ hasText: 'Log out from this device?' })
        .getByRole('button', { name: 'Log out', exact: true }).click({ timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => window.ponderStorage.rs.connected)).toBe(false);
    await expect(page.getByRole('button', { name: 'Open account', exact: true })).toHaveCount(0);
}

async function readTask(page, title, path) {
    return page.evaluate(async ({ title, path }) => {
        // The wire client bypasses the remoteStorage.js cache.
        const { remote } = window.ponderStorage.rs;
        const directory = '/tasks/_rs/resources/';
        const read = async key => {
            const response = await remote.get(key);
            if (response.statusCode !== 200) return { status: response.statusCode };

            const body = response.body instanceof ArrayBuffer ? new TextDecoder().decode(response.body) : response.body;
            const record = typeof body === 'string' ? JSON.parse(body) : body;
            return {
                status: 200, path: key, url: remote.href.replace(/\/$/, '') + key,
                documentUrl: record.url, triples: record.resource.triples,
            };
        };

        if (path) return read(path);

        const listing = await remote.get(directory);
        if (listing.statusCode !== 200) return null;

        for (const key of Object.keys(listing.body).filter(key => !key.endsWith('/'))) {
            const record = await read(directory + key);
            if (record.triples?.some(line => line.includes('<https://schema.org/name> ' + JSON.stringify(title)))) {
                return record;
            }
        }

        return null;
    }, { title, path });
}

function taskRow(page, title) {
    return page.getByRole('listitem').filter({ hasText: title });
}

async function selectTask(page, title) {
    await taskRow(page, title).locator('button[aria-label^="Select task"]').click();
}

async function showCompleted(page) {
    const show = page.getByRole('button', { name: 'Show completed', exact: true });
    const hide = page.getByRole('button', { name: 'Hide completed', exact: true });
    await expect(show.or(hide)).toBeVisible({ timeout: 30_000 });
    if (await show.isVisible()) await show.click();
}

test('remoteStorage persists task changes across reload and reconnect without resolving synthetic URLs', async ({
    page, browser, baseURL, request,
}) => {
    const syntheticRequests = [];
    const profileErrors = [];
    const syncDiagnostics = [];
    const watchProfile = page => {
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.hostname.endsWith('.invalid')) syntheticRequests.push(url.href);
        });
        page.on('pageerror', error => {
            syncDiagnostics.push(error.message);
            if (/not a valid webId/i.test(error.message)) profileErrors.push(error.message);
        });
        page.on('console', message => {
            if (message.type() === 'error') syncDiagnostics.push(message.text());
        });
        page.on('response', response => {
            const request = response.request();
            if (request.method() !== 'PUT' || !response.url().includes('/tasks/_rs/resources/')) return;
            syncDiagnostics.push({
                status: response.status(),
                completed: request.postData()?.includes('CompletedActionStatus'),
            });
        });
    };
    watchProfile(page);

    await connect(page, baseURL);
    const title = 'Task saved to remoteStorage';
    const description = 'Task description edited in Focus';
    const task = page.getByRole('textbox', { name: 'Task name' });
    await task.fill(title);
    await task.press('Enter');
    await expect(taskRow(page, title)).toBeVisible();

    let saved;
    await expect.poll(async () => {
        saved = await readTask(page, title);
        return saved;
    }, { timeout: 20_000, message: 'Find the task document on the remoteStorage server' })
        .toMatchObject({ url: expect.stringContaining(origin + '/storage/' + username + '/tasks/') });
    const anonymous = await request.get(saved.url);
    expect([401, 403]).toContain(anonymous.status());

    await selectTask(page, title);
    await page.getByRole('button', { name: 'Edit description', exact: true }).click();
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill(description);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await readTask(page, title, saved.path)).triples, { timeout: 20_000 })
        .toEqual(expect.arrayContaining([expect.stringContaining('<https://schema.org/description> "' + description + '"')]));

    // The provider can acknowledge a write while Focus is still reconciling its local models.
    await expect(page.getByText('Online', { exact: true })).toHaveCount(1, { timeout: 20_000 });
    await taskRow(page, title).getByRole('checkbox').click();
    try {
        await expect.poll(async () => (await readTask(page, title, saved.path)).triples, { timeout: 20_000 })
            .toEqual(expect.arrayContaining([expect.stringContaining(
                '<https://schema.org/actionStatus> <https://schema.org/CompletedActionStatus>',
            )]));
    } catch (error) {
        const localTask = await page.evaluate(async url => {
            const document = await window.ponderStorage.api.readFocusDocument(url);
            return document.tasks.map(({ status, completedAt }) => ({ status, completedAt }));
        }, saved.documentUrl).catch(error => error.message);
        console.log('Completion sync diagnostic', JSON.stringify({ localTask, syncDiagnostics }));
        throw error;
    }

    await page.reload();
    await expectConnected(page);
    await showCompleted(page);
    await expect(taskRow(page, title)).toBeVisible();
    await expect(page.getByText(/is not a valid webId/i)).toHaveCount(0);

    await disconnect(page);
    await connect(page, baseURL);
    await showCompleted(page);
    await expect(taskRow(page, title)).toBeVisible();

    const fresh = await browser.newContext();
    try {
        const second = await fresh.newPage();
        watchProfile(second);
        await connect(second, baseURL);
        await showCompleted(second);
        await selectTask(second, title);
        await expect(second.getByText(description, { exact: true })).toBeVisible();
        await expect(second.getByRole('button', { name: 'Undo task', exact: true })).toBeVisible();

        await expect(second.getByText('Online', { exact: true })).toHaveCount(1, { timeout: 20_000 });
        await second.getByRole('button', { name: 'Delete', exact: true }).click();
        await second.getByRole('dialog').or(second.getByRole('alertdialog'))
            .getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(taskRow(second, title)).toHaveCount(0);
        // Focus syncs a deletion as a tombstone so older clients do not resurrect the task.
        await expect.poll(async () => (await readTask(second, title, saved.path)).triples, { timeout: 20_000 })
            .toEqual(expect.arrayContaining([expect.stringContaining(
                '<http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://vocab.noeldemartin.com/crdt/Tombstone>',
            )]));
    } finally {
        await fresh.close();
    }

    expect(syntheticRequests).toEqual([]);
    expect(profileErrors).toEqual([]);
});
