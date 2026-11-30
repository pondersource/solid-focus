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

test('remoteStorage account writes a task and recovers it in a fresh browser', async ({
    page, browser, baseURL, request,
}) => {
    await connect(page, baseURL);
    const title = 'Task saved to remoteStorage';
    const privateStorage = origin + '/storage/' + username + '/';
    const responses = [];
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin !== origin || !url.pathname.startsWith('/storage/')) return;
        responses.push({
            method: response.request().method(),
            status: response.status(),
            task: (response.request().postData() || '').includes(title),
        });
    });
    const written = page.waitForResponse(response => response.ok()
        && response.url().startsWith(privateStorage)
        && response.request().method() === 'PUT'
        && (response.request().postData() || '').includes(title), { timeout: 30_000 }).catch(error => error);

    const task = page.getByRole('textbox', { name: 'Task name' });
    await task.fill(title);
    await task.press('Enter');
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    const saved = await written;
    if (saved instanceof Error) {
        throw new Error('No remoteStorage task write. Storage responses: ' + JSON.stringify(responses.slice(-20)),
            { cause: saved });
    }
    const anonymous = await request.get(saved.url());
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
