const { randomUUID } = require('node:crypto');
const { test, expect } = require('@playwright/test');

const server = process.env.FOCUS_LWS_SERVER;

test.skip(!server, 'Requires the disposable CSS-LWS server');
test.use({ ignoreHTTPSErrors: true });

async function json(response, operation) {
    expect(response.ok(), operation + ': HTTP ' + response.status()).toBe(true);
    return response.json();
}

async function register(api, redirectUri) {
    const email = 'focus-' + randomUUID() + '@example.test';
    const password = randomUUID();
    const account = await json(await api.post(new URL('.account/account/', server).href, { data: {} }), 'Create account');
    const headers = { authorization: 'CSS-Account-Token ' + account.authorization };
    const { controls } = await json(await api.get(new URL('.account/', server).href, { headers }), 'Read account controls');
    await json(await api.post(controls.password.create, { headers, data: { email, password } }), 'Set password');
    const { pod } = await json(await api.post(controls.account.pod, {
        headers, data: { name: 'focus', settings: { linkStorage: true } },
    }), 'Create private storage');
    const issuer = await json(await api.get(new URL('.well-known/openid-configuration', server).href), 'Read issuer metadata');
    const client = await json(await api.post(issuer.registration_endpoint, {
        data: {
            redirect_uris: [redirectUri],
            response_types: ['code'],
            grant_types: ['authorization_code'],
            token_endpoint_auth_method: 'none',
            application_type: 'web',
            scope: 'openid webid',
            id_token_signed_response_alg: 'ES256',
        },
    }), 'Register test client');

    return { email, password, pod, options: { issuer: server, clientId: client.client_id, redirectUri, idTokenSigningAlg: 'ES256' } };
}

async function configure(page, options) {
    // Supply only a disposable public OIDC registration. Discovery, login,
    // consent, token exchange and storage requests use the production client.
    await page.route('**/storage/domains.js', async route => {
        const response = await route.fetch();
        await route.fulfill({
            response,
            body: (await response.text()) + `
{
    const domains = window.PonderSourceDomains;
    const connect = domains.connectApp;
    window.PonderSourceDomains = {
        ...domains,
        connectApp(module, options) {
            return connect(module, { ...options, widgetOptions: { ...options.widgetOptions, lwsOpenID: ${JSON.stringify(options)} } });
        },
    };
}
`,
        });
    });
}

async function connect(page, account) {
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

    await page.locator('.rs-choose-lws').click();
    await page.locator('[name="rs-lws-address"]').fill(account.pod);
    await page.locator('.rs-lws-connect').click();
    await expect(page).toHaveURL(url => url.origin === new URL(server).origin);
    const email = page.locator('#email');
    const consent = page.getByRole('button', { name: 'Authorize', exact: true });
    await expect(email.or(consent)).toBeVisible();
    if (await email.isVisible()) {
        await email.fill(account.email);
        await page.locator('#password').fill(account.password);
        await page.getByRole('button', { name: 'Log in', exact: true }).click();
    }
    await consent.click();
    await expect(page).toHaveURL(url => url.origin === new URL(account.options.redirectUri).origin);
    await expect.poll(() => page.evaluate(() => {
        const rs = window.ponderStorage?.rs;
        return rs?.connected ? rs.backend : null;
    })).toBe('lws');
}

async function findStoredTask(page, title, path) {
    return page.evaluate(async ({ title, path }) => {
        const { remote } = window.ponderStorage.rs;
        const directory = '/tasks/_rs/resources/';
        const listing = await remote.get(directory);
        const keys = path ? [path] : Object.keys(listing.body ?? {}).filter(key => !key.endsWith('/'))
            .map(key => directory + key);
        for (const key of keys) {
            const response = await remote.get(key);
            const body = response.body instanceof ArrayBuffer ? new TextDecoder().decode(response.body) : response.body;
            if (response.statusCode === 200 && JSON.stringify(body ?? '').includes(title)) {
                return { path: key, listingStatus: listing.statusCode };
            }
        }
        return { path: null, listingStatus: listing.statusCode, entries: keys.length };
    }, { title, path });
}

test('writes a private task through LWS and recovers it after signing in on a fresh browser', async ({
    page, browser, baseURL, playwright,
}) => {
    const api = await playwright.request.newContext({ ignoreHTTPSErrors: true });
    const account = await register(api, baseURL);
    const syntheticRequests = [];
    const observe = page => page.on('request', request => {
        if (new URL(request.url()).hostname.endsWith('.invalid')) syntheticRequests.push(request.url());
    });
    observe(page);
    await configure(page, account.options);
    await page.goto(baseURL);
    await connect(page, account);

    const title = 'Private LWS Focus task';
    const saved = page.waitForResponse(response => response.ok() && response.url().startsWith(account.pod)
        && ['PUT', 'POST'].includes(response.request().method()) && response.request().postData()?.includes(title));
    const name = page.getByRole('textbox', { name: 'Task name' });
    await name.fill(title);
    await name.press('Enter');
    const response = await saved;
    const documentUrl = new URL(response.headers().location || response.url(), response.url()).href;
    const anonymous = await playwright.request.newContext({ ignoreHTTPSErrors: true });
    try {
        expect([401, 403, 404]).toContain((await anonymous.get(documentUrl)).status());
    } finally {
        await anonymous.dispose();
        await api.dispose();
    }

    let stored;
    await expect.poll(async () => {
        stored = await findStoredTask(page, title);
        return stored;
    }, { timeout: 20_000, message: 'Find the task through the LWS storage index before navigating' })
        .toMatchObject({ path: expect.any(String) });
    await expect(page.getByText('Online', { exact: true })).toHaveCount(1, { timeout: 20_000 });

    await page.reload();
    await page.waitForFunction(() => window.ponderStorage);
    await page.evaluate(() => window.ponderStorage.ready);
    // The current LWS runtime remembers the address and keeps credentials in memory.
    expect(await page.evaluate(() => window.ponderStorage.rs.connected)).toBe(false);

    const fresh = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
        const second = await fresh.newPage();
        observe(second);
        await configure(second, account.options);
        await second.goto(baseURL);
        await connect(second, account);
        await expect.poll(() => findStoredTask(second, title, stored.path), {
            timeout: 20_000, message: 'Read the persisted task through a new LWS connection',
        }).toMatchObject({ path: stored.path });
        await expect(second.getByText(title, { exact: true })).toBeVisible({ timeout: 30_000 });
    } finally {
        await fresh.close();
    }
    expect(syntheticRequests).toEqual([]);
});
