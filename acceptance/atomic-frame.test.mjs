import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const origin = 'http://localhost:19127';
const core = 'https://atomicdata.dev/properties/';
const table = 'task-table';
const rowClass = 'task-class';
const rows = new Map();
const preferences = new Map();
const bundle = await readFile(new URL('../dist-atomic/focus-0.2.1.js', import.meta.url));

const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    const errors = [];
    const consoleErrors = [];
    const operations = [];
    page.on('console', message => {
        if (['error', 'warning'].includes(message.type())) consoleErrors.push(message.text());
    });
    page.on('pageerror', error => errors.push(error.stack));
    await page.exposeFunction('focusFixture', ({ op, ...request }) => {
        operations.push(op);
        switch (op) {
            case 'getPreferences':
                return Object.fromEntries(preferences);
            case 'setPreference':
                if (request.value === null) preferences.delete(request.key);
                else preferences.set(request.key, request.value);
                return;
            case 'data':
                return { table, rowClass };
            case 'query':
                return [...rows].filter(([, props]) => props[request.property] === request.value)
                    .map(([subject]) => subject)
                    .slice(request.page * request.pageSize, (request.page + 1) * request.pageSize);
            case 'get':
                return request.subjects.map(subject => ({ subject, props: rows.get(subject) }));
            case 'create': {
                const subject = 'row-' + (rows.size + 1);
                const props = { ...request.propVals, [core + 'parent']: request.parent, [core + 'isA']: request.isA };
                rows.set(subject, props);
                return { subject, props };
            }
            case 'save':
                rows.set(request.subject, request.props);
                return;
            default:
                throw new Error('Unexpected Focus fixture operation ' + op);
        }
    });
    await page.route(origin + '/', route => route.fulfill({
        contentType: 'text/html',
        body: '<iframe title="Focus" width="1000" height="650" sandbox="allow-scripts allow-modals" src="/frame"></iframe>',
    }));
    await page.route(origin + '/focus.js', route => route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        contentType: 'text/javascript',
        body: bundle,
    }));
    await page.route(origin + '/frame', route => route.fulfill({
        headers: {
            'content-security-policy': "sandbox allow-scripts allow-modals; default-src 'none'; script-src 'nonce-test'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; font-src data:",
        },
        contentType: 'text/html',
        body: `<!doctype html>
            <div id="root"></div>
            <script type="module" nonce="test">
                import { view } from './focus.js';
                const call = (op, args) => focusFixture({ op, ...args });
                const row = ({ subject, props }) => ({
                    subject,
                    get: key => props[key],
                    set: (key, value) => { props[key] = value; },
                    save: () => call('save', { subject, props }),
                });
                await view({
                    root: document.getElementById('root'),
                    store: {
                        ui: {
                            getPreferences: () => call('getPreferences'),
                            setPreference: (key, value) => call('setPreference', { key, value }),
                        },
                        getData: () => call('data'),
                        query: args => call('query', args),
                        getMany: async subjects => (await call('get', { subjects })).map(row),
                        newResource: async args => row(await call('create', args)),
                    },
                });
            </script>`,
    }));
    try {
        await page.goto(origin);
        const frame = page.frameLocator('iframe[title="Focus"]');
        assert.equal(await frame.locator('html').evaluate(() => window.origin), 'null');
        await expect(frame.getByText('Add your first task to the current drive.')).toBeVisible();
        await frame.getByRole('textbox', { name: 'Task name', exact: true }).fill('Smoke test task');
        await frame.getByRole('button', { name: 'Continue', exact: true }).click();
        await expect(frame.getByRole('checkbox', { name: 'Smoke test task' })).toBeVisible();
        await frame.locator('html').evaluate(() => {
            localStorage.setItem('atomic-smoke-pref', 'compact');
            sessionStorage.setItem('atomic-smoke-session', 'temporary');
        });
        await expect.poll(() => preferences.get('atomic-smoke-pref')).toBe('compact');
        await page.reload();
        await expect(frame.getByRole('checkbox', { name: 'Smoke test task' })).toBeVisible();
        assert.deepEqual(await frame.locator('html').evaluate(() => [
            localStorage.getItem('atomic-smoke-pref'),
            sessionStorage.getItem('atomic-smoke-session'),
        ]), ['compact', null]);
        assert.deepEqual(errors, []);
    } catch (error) {
        if (errors.length) {
            console.error(errors.join('\n'));
            const lines = bundle.toString().split('\n');
            for (const [, line, column] of errors.join('\n').matchAll(/focus\.js:(\d+):(\d+)/g)) {
                const offset = Number(column) - 1;
                console.error(lines[Number(line) - 1]?.slice(Math.max(0, offset - 50), offset + 60));
            }
        }
        console.error(consoleErrors.join('\n'));
        const frame = page.frameLocator('iframe[title="Focus"]');
        console.error(await frame.locator('body').innerText({ timeout: 1000 }).catch(() => 'Frame body unavailable'));
        console.error(JSON.stringify(await frame.locator('html').evaluate(() => ({
            crypto: typeof globalThis.crypto?.subtle,
            href: location.href,
        })).catch(() => ({}))));
        console.error(JSON.stringify({ operations, rows: [...rows] }).slice(0, 5000));
        throw error;
    }
} finally {
    await browser.close();
}
