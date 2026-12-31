// Focus on the stand-in for rs.js, so without a storage server. remotestorage.spec.cjs uses the real one.
const { createHash } = require('node:crypto');
const { test: base, expect } = require('@playwright/test');
const { fixtures } = require('./rs-stub/playwright.cjs');

const root = 'https://tasks.storage.pondersource.invalid/';
const isLocal = url => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
const blockOutside = context => context.route(url => !isLocal(url), route => route.abort());

const test = base.extend(fixtures).extend({
    // Nothing outside this computer is reached. The storage itself answers inside the stand-in.
    context: async ({ context }, use) => {
        await blockOutside(context);
        await use(context);
    },
    newDevice: async ({ newDevice }, use) => {
        await use(async options => {
            const page = await newDevice(options);
            await blockOutside(page.context());
            return page;
        });
    },
});

test.use({ rsScript: '**/storage/remotestorage-all.js', serviceWorkers: 'block' });

/** The tasks data module names each file after the address of the document in it. */
const pathOf = url => '/tasks/_rs/resources/url-' + createHash('sha256').update(url).digest('hex');

const documents = storage => storage.paths('/tasks/_rs/resources/').map(path => ({ path, ...storage.json(path) }));

/** The saved document of the task with this name. */
function savedTask(storage, name) {
    return documents(storage).find(({ resource }) =>
        resource.triples?.some(line => line.includes('<https://schema.org/name> ' + JSON.stringify(name))));
}

const statements = (storage, name) => savedTask(storage, name)?.resource.triples.join('\n') ?? '';

const taskRow = (page, name) => page.getByRole('listitem').filter({ hasText: name });

async function addTask(page, name) {
    const input = page.getByRole('textbox', { name: 'Task name' });
    await input.fill(name);
    await input.press('Enter');
    await expect(taskRow(page, name)).toBeVisible();
}

/** Waits until the sync that is going on has ended. A change made just before that waits for the next one. */
async function synced(page) {
    await expect(page.getByText('Online', { exact: true })).toBeVisible({ timeout: 20_000 });
}

async function saved(page, storage, name) {
    await expect.poll(() => savedTask(storage, name)).toBeDefined();
    await synced(page);
}

async function selectTask(page, name) {
    await page.getByRole('button', { name: `Select task "${name}"`, exact: true }).click();
}

/** Waits until this device has what is in the storage, and starts Focus again. Focus looks for changes when it starts. */
async function restart(page, storage) {
    await page.waitForFunction(() => window.ponderStorage?.rs.connected);
    await storage.notify();
    await page.reload();
}

/** Keeps the changes of this device from the storage, while Focus goes on syncing with rs.js. Returns how to undo it. */
async function cutOff(page) {
    await page.evaluate(() => {
        const call = window.__rsStubCall;
        window.__rsStubCall = async (action, args) => {
            if (window.isCutOff) return { error: 'Offline', message: 'No connection' };
            return call(action, args);
        };
        window.isCutOff = true;
    });
    return () => page.evaluate(() => {
        window.isCutOff = false;
        return window.__rsStub.startSync();
    });
}

async function describeTask(page, description) {
    await page.getByRole('button', { name: 'Edit description', exact: true }).click();
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill(description);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(description, { exact: true })).toBeVisible();
}

async function deleteTask(page) {
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: 'Delete', exact: true }).click();
}

const notice = (page, text) => page.getByRole('alert').filter({ hasText: text });

/** Two devices that show the same task. */
async function onTwoDevices(page, storage, newDevice, name) {
    await page.goto('./');
    await addTask(page, name);
    await saved(page, storage, name);
    const other = await newDevice();
    await other.goto('./');
    await selectTask(other, name);
    await synced(other);
    await selectTask(page, name);
    return other;
}

async function connect(page, storage) {
    await page.getByRole('heading', { name: 'Connect your storage', exact: true }).click();
    await page.locator('.rs-choose-rs').click();
    await page.getByPlaceholder('user@provider.com').fill(storage.userAddress);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

/** Presses the disconnect button of the storage widget, and returns the question that Focus asks then. */
async function disconnect(page) {
    const button = page.locator('.rs-box-connected .rs-disconnect');
    // The widget closes itself after a while, and on a click elsewhere.
    await expect(async () => {
        if (await page.locator('.rs-widget.rs-closed').count()) await page.locator('.rs-widget').click({ timeout: 1000 });
        await button.click({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    const question = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: 'Log out from this device?' });
    await expect(question).toBeVisible();
    return question;
}

test('a task is saved, and its changes follow', async ({ page, storage }) => {
    await page.goto('./');
    await addTask(page, 'Buy bread');
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/PotentialActionStatus>');
    await saved(page, storage, 'Buy bread');
    const { path, url } = savedTask(storage, 'Buy bread');
    expect(url.startsWith(root + 'tasks/main/')).toBe(true);
    expect(path).toBe(pathOf(url));
    expect(storage.contentType(path)).toMatch(/^application\/json/);

    await selectTask(page, 'Buy bread');
    await page.getByRole('button', { name: 'Edit description', exact: true }).click();
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Whole grain');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "Whole grain"');
    await saved(page, storage, 'Buy bread');

    await taskRow(page, 'Buy bread').getByRole('checkbox').click();
    await expect.poll(() => statements(storage, 'Buy bread'))
        .toContain('<https://schema.org/actionStatus> <https://schema.org/CompletedActionStatus>');
    await saved(page, storage, 'Buy bread');

    await deleteTask(page);
    // A mark stays behind, so that other devices delete the task too.
    await expect.poll(() => storage.json(path).resource.triples.join('\n')).toContain('<https://vocab.noeldemartin.com/crdt/Tombstone>');
    expect(savedTask(storage, 'Buy bread')).toBeUndefined();
});

test('a task appears on another device, and changes there come back', async ({ page, storage, newDevice }) => {
    await page.goto('./');
    await addTask(page, 'Water the plants');
    await saved(page, storage, 'Water the plants');

    const other = await newDevice();
    await other.goto('./');
    await selectTask(other, 'Water the plants');
    await other.getByRole('button', { name: 'Make important', exact: true }).click();
    await expect.poll(() => statements(storage, 'Water the plants')).toContain('ical#priority');

    await restart(page, storage);
    await selectTask(page, 'Water the plants');
    await expect(page.getByText('This task is marked as important')).toBeAttached();
});

test('a list is saved, and appears on another device with its tasks', async ({ page, storage, newDevice }) => {
    await page.goto('./');
    await addTask(page, 'First task');
    await saved(page, storage, 'First task');
    await page.getByRole('button', { name: 'Show lists', exact: true }).click();
    await page.getByRole('button', { name: 'New list', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Groceries');
    await page.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
    await expect.poll(() => documents(storage).map(({ url }) => url)).toContain(root + 'tasks/main/groceries/');
    await synced(page);
    await addTask(page, 'Oranges');
    await expect.poll(() => savedTask(storage, 'Oranges')?.url).toContain(root + 'tasks/main/groceries/');

    const other = await newDevice();
    await other.goto('./');
    await other.getByRole('button', { name: 'Show lists', exact: true }).click();
    await other.getByRole('link', { name: 'Groceries' }).click();
    await expect(taskRow(other, 'Oranges')).toBeVisible();
    await expect(taskRow(other, 'First task')).toHaveCount(0);
});

test('a task that another app saved shows up', async ({ page, storage }) => {
    await page.goto('./');
    await addTask(page, 'Made in Focus');
    await saved(page, storage, 'Made in Focus');

    const url = root + 'tasks/main/from-another-app';
    const type = '<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>';
    await storage.write(pathOf(url), {
        '@context': 'http://remotestorage.io/spec/modules/tasks/rdf-resource',
        'url': url,
        'resource': { kind: 'rdf', etag: '"another-app"', triples: [
            `<${url}#it> ${type} <https://schema.org/Action> .`,
            `<${url}#it> <https://schema.org/name> "Made in another app" .`,
            `<${url}#it> <https://schema.org/actionStatus> <https://schema.org/PotentialActionStatus> .`,
        ] },
    });
    await restart(page, storage);
    await expect(taskRow(page, 'Made in another app')).toBeVisible();
    await expect(taskRow(page, 'Made in Focus')).toBeVisible();
});

test('a task made offline is saved when the connection is back', async ({ page, storage, newDevice }) => {
    await page.goto('./');
    await addTask(page, 'Made at home');
    await saved(page, storage, 'Made at home');

    storage.offline = true;
    await addTask(page, 'Made on the train');
    // Focus says this once the task is saved on the device.
    await expect(page.getByText('There are local changes that haven\'t been synchronized yet.')).toBeVisible();
    await page.reload();
    await expect(taskRow(page, 'Made on the train')).toBeVisible();
    expect(savedTask(storage, 'Made on the train')).toBeUndefined();

    storage.offline = false;
    await storage.notify();
    await saved(page, storage, 'Made on the train');
    const other = await newDevice();
    await other.goto('./');
    await expect(taskRow(other, 'Made on the train')).toBeVisible();
});

test('the Synchronize button looks for changes', async ({ page, storage }) => {
    await page.goto('./');
    await addTask(page, 'Buy bread');
    await saved(page, storage, 'Buy bread');
    await page.getByRole('button', { name: 'Open account', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Account' });
    const failed = dialog.getByText('There has been an error connecting.');
    await dialog.getByRole('button', { name: 'Synchronize', exact: true }).click();
    await expect(dialog.getByText('Everything is up to date.').or(failed)).toBeVisible();
    await expect(failed).toHaveCount(0);
});

test('a change made right after a save is saved too', async ({ page, storage }) => {
    await page.goto('./');
    await addTask(page, 'Buy bread');
    await expect.poll(() => savedTask(storage, 'Buy bread'), { intervals: [50] }).toBeDefined();
    await taskRow(page, 'Buy bread').getByRole('checkbox').click();
    await expect.poll(() => statements(storage, 'Buy bread'), { timeout: 15_000 })
        .toContain('<https://schema.org/actionStatus> <https://schema.org/CompletedActionStatus>');
});

test('tasks that are added quickly are saved once', async ({ page, storage, newDevice }) => {
    await page.goto('./');
    await addTask(page, 'First');
    await addTask(page, 'Second');
    await addTask(page, 'Third');
    await expect(page.getByText('There are local changes that haven\'t been synchronized yet.')).toHaveCount(0, { timeout: 20_000 });
    await synced(page);

    const other = await newDevice();
    await other.goto('./');
    await expect(taskRow(other, 'Third')).toBeVisible();
    for (const name of ['First', 'Second', 'Third']) await expect(taskRow(other, name)).toHaveCount(1);
    expect(documents(storage).filter(({ url }) => /\/main\/./.test(url))).toHaveLength(3);
});

test('a change on another device shows up at once', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    await describeTask(other, 'Whole grain');
    await expect(page.getByText('Whole grain', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(notice(page, 'another device')).toHaveCount(0);
});

test('a later change on another device replaces an edit, which can be put back', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    const reconnect = await cutOff(page);
    await describeTask(page, 'My version');
    await synced(page);
    await describeTask(other, 'Their version');
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "Their version"');
    await synced(other);

    await reconnect();
    await expect(page.getByText('Their version', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(notice(page, '"Buy bread" was also changed on another device. That version is shown now.')).toBeVisible();
    await synced(page);
    expect(statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "Their version"');

    await page.getByRole('button', { name: 'Use my version', exact: true }).click();
    await expect(page.getByText('My version', { exact: true })).toBeVisible();
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "My version"');
    await expect(other.getByText('My version', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(notice(other, 'another device')).toHaveCount(0);
});

test('changes to different fields are both kept', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    const reconnect = await cutOff(page);
    await describeTask(page, 'My version');
    await synced(page);
    await other.getByRole('button', { name: 'Make important', exact: true }).click();
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('ical#priority');

    await reconnect();
    await expect(page.getByText('This task is marked as important')).toBeAttached({ timeout: 20_000 });
    await expect(page.getByText('My version', { exact: true })).toBeVisible();
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "My version"');
    expect(statements(storage, 'Buy bread')).toContain('ical#priority');
    await expect(other.getByText('My version', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(notice(page, 'another device')).toHaveCount(0);
});

test('a task changed here and deleted on another device can be put back', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    const reconnect = await cutOff(page);
    await describeTask(page, 'My version');
    await synced(page);
    await deleteTask(other);
    await expect.poll(() => savedTask(storage, 'Buy bread')).toBeUndefined();

    await reconnect();
    await expect(notice(page, '"Buy bread" was deleted on another device after you changed it here.')).toBeVisible({ timeout: 20_000 });
    await expect(taskRow(page, 'Buy bread')).toHaveCount(0);
    await synced(page);
    expect(savedTask(storage, 'Buy bread')).toBeUndefined();

    await page.getByRole('button', { name: 'Use my version', exact: true }).click();
    await expect(taskRow(page, 'Buy bread')).toBeVisible();
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "My version"');
    await expect(taskRow(other, 'Buy bread')).toBeVisible({ timeout: 20_000 });
});

test('an edit made offline makes way for a later one when the connection is back', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    await page.context().setOffline(true);
    await describeTask(page, 'My version');
    await describeTask(other, 'Their version');
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "Their version"');

    await page.context().setOffline(false);
    await expect(page.getByText('Their version', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(notice(page, '"Buy bread" was also changed on another device.')).toBeVisible();
});

test('a task deleted here and changed on another device ends the same on both', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    const reconnect = await cutOff(page);
    await deleteTask(page);
    await expect(taskRow(page, 'Buy bread')).toHaveCount(0);
    await synced(page);
    await describeTask(other, 'Their version');
    await expect.poll(() => statements(storage, 'Buy bread')).toContain('<https://schema.org/description> "Their version"');

    await reconnect();
    await synced(page);
    await expect(taskRow(other, 'Buy bread')).toHaveCount(0, { timeout: 20_000 });
    await expect(taskRow(page, 'Buy bread')).toHaveCount(0);
    const tasks = documents(storage).filter(({ url }) => /\/main\/./.test(url));
    expect(tasks).toHaveLength(1);
    expect(tasks[0].resource.triples.join()).toContain('crdt/Tombstone');

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await synced(page);
    await expect(taskRow(page, 'Buy bread')).toHaveCount(0);
});

test('an open form keeps what is typed, and takes the rest from the other device', async ({ page, storage, newDevice }) => {
    const other = await onTwoDevices(page, storage, newDevice, 'Buy bread');
    await page.getByRole('button', { name: 'Edit description', exact: true }).click();
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Whole grain');
    await other.getByRole('button', { name: 'Edit description', exact: true }).click();
    await other.getByRole('textbox', { name: 'Name', exact: true }).fill('Bake bread');
    await other.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Bake bread', { timeout: 20_000 });
    await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Whole grain');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => statements(storage, 'Bake bread')).toContain('<https://schema.org/description> "Whole grain"');
});

test.describe('without a connection', () => {
    test.use({ connected: false });

    test('tasks made before connecting are backed up', async ({ page, storage }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Get started', exact: true }).first().click();
        await addTask(page, 'Made before connecting');

        await connect(page, storage);
        await page.getByRole('button', { name: 'Back up now', exact: true }).click();
        await expect.poll(() => savedTask(storage, 'Made before connecting')?.url).toContain(root + 'tasks/main/');
        await expect(taskRow(page, 'Made before connecting')).toBeVisible();
    });

    test('logging in brings the tasks, and logging out leaves them in the storage', async ({ page, storage, newDevice }) => {
        const first = await newDevice({ connected: true });
        await first.goto('./');
        await addTask(first, 'Already in the storage');
        await saved(first, storage, 'Already in the storage');

        await page.goto('./');
        await expect(page.getByRole('button', { name: 'Get started', exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: 'Log in', exact: true })).toHaveCount(0);
        await connect(page, storage);
        // With rs.js, the browser comes back from the login page at this point.
        await restart(page, storage);
        await expect(taskRow(page, 'Already in the storage')).toBeVisible();

        // The storage widget is the only place to log out, and it asks first.
        await synced(page);
        await page.getByRole('button', { name: 'Open account', exact: true }).click();
        const account = page.getByRole('dialog', { name: 'Account' });
        await expect(account.getByRole('button', { name: 'Synchronize', exact: true })).toBeVisible();
        await expect(account.getByRole('button', { name: 'Log out', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(account).toHaveCount(0);

        const question = await disconnect(page);
        await question.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(question).toHaveCount(0);
        await expect(taskRow(page, 'Already in the storage')).toBeVisible();
        expect(await page.evaluate(() => window.ponderStorage.rs.connected)).toBe(true);

        await (await disconnect(page)).getByRole('button', { name: 'Log out', exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.ponderStorage.rs.connected)).toBe(false);
        await expect(page.getByRole('button', { name: 'Get started', exact: true }).first()).toBeVisible();
        await expect(taskRow(page, 'Already in the storage')).toHaveCount(0);
        expect(savedTask(storage, 'Already in the storage')).toBeDefined();
    });
});
