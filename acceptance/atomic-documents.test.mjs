import assert from 'node:assert/strict';
import test from 'node:test';

import { documentKey, openDriveDocuments } from '../src/atomic/documents.ts';

const core = 'https://atomicdata.dev/properties/';
const description = core + 'description';
const name = core + 'name';
const parent = core + 'parent';
const type = core + 'isA';
const shortname = core + 'shortname';
const table = 'task-table';
const rowClass = 'task-class';
const collection = 'https://focus.invalid/tasks/';
const id = collection + 'workspace/';
const notFound = () => new Error('Document not found');
const alreadyExists = () => new Error('Document already exists');

function drive() {
    const data = new Map();
    const pages = [];
    let failNextSave = false;
    let next = 0;

    function asRow(subject) {
        const props = { ...data.get(subject) };
        return {
            subject,
            get: (key) => props[key],
            set: (key, value) => { props[key] = value; },
            async save() {
                if (failNextSave) {
                    failNextSave = false;
                    throw new Error('Save interrupted');
                }
                data.set(subject, props);
            },
            async destroy() {
                data.delete(subject);
            },
        };
    }

    return {
        data,
        pages,
        failOneSave: () => { failNextSave = true; },
        async getData() {
            return { table, rowClass };
        },
        async query({ property, value, page, pageSize }) {
            pages.push(page);
            return [...data].filter(([, props]) => props[property] === value)
                .map(([subject]) => subject).slice(page * pageSize, (page + 1) * pageSize);
        },
        async getMany(subjects) {
            return subjects.map(asRow);
        },
        async newResource({ parent: rowParent, isA, propVals }) {
            const subject = 'row-' + ++next;
            data.set(subject, { ...propVals, [parent]: rowParent, [type]: isA });
            return asRow(subject);
        },
    };
}

test('Focus documents retain their JSON-LD graph across drive view reloads', async () => {
    const store = drive();
    const documents = await openDriveDocuments(store);
    const original = { '@graph': [{ '@id': id, name: 'Initial name' }, { '@id': id + '#metadata' }] };
    await documents.create({ id, collection, document: original }, 'Initial name', alreadyExists);

    const reopened = await openDriveDocuments(store);
    assert.deepEqual(await reopened.read(id), original);
    await reopened.update(id, (document) => {
        document['@graph'][0].name = 'Edited name';
        return { document, title: 'Edited name' };
    }, notFound);
    assert.equal((await documents.read(id))['@graph'][0].name, 'Edited name');
    assert.deepEqual(Object.keys(await documents.list(collection)), [id]);
    await reopened.delete(id, notFound);
    assert.equal(await documents.read(id), undefined);
    await assert.rejects(documents.delete(id, notFound), /Document not found/);
});

test('A failed commit preserves its previous document and allows retry', async () => {
    const store = drive();
    const documents = await openDriveDocuments(store);
    await documents.create({ id, collection, document: { value: 1 } }, 'Task', alreadyExists);
    await assert.rejects(documents.create({ id, collection, document: {} }, 'Task', alreadyExists), /already exists/);

    store.failOneSave();
    const update = () => documents.update(id, () => ({ document: { value: 2 }, title: 'Task' }), notFound);
    await assert.rejects(update(), /interrupted/);
    assert.deepEqual(await documents.read(id), { value: 1 });
    await update();
    assert.deepEqual(await documents.read(id), { value: 2 });
});

test('The adapter paginates, skips unrelated rows, and detects duplicate stored documents', async () => {
    const store = drive();
    const documents = await openDriveDocuments(store);

    for (let index = 0; index < 101; index++) {
        store.data.set('unrelated-' + index, { [parent]: table, [type]: [rowClass] });
    }

    await documents.create({ id, collection, document: { value: 3 } }, 'Workspace', alreadyExists);
    const own = store.data.get('row-1');
    store.data.set('foreign', { ...own, [parent]: 'another-table' });
    assert.deepEqual(Object.keys(await documents.list(collection)), [id]);
    assert.ok(store.pages.includes(1));

    store.data.set('duplicate', { ...own, [shortname]: await documentKey(id) });
    await assert.rejects(documents.read(id), /duplicate/);
    await assert.rejects(documents.list(collection), /duplicate/);
});

test('Prototype records retain their payload and are skipped after a successful import marker', async () => {
    const store = drive();
    const documents = await openDriveDocuments(store);
    const payload = '{"workspace":"Personal","list":"Inbox","due":"","notes":"keep this","done":false}';
    store.data.set('old-1', {
        [parent]: table, [type]: [rowClass], [name]: 'Original task',
        [description]: 'focus-task/v1:' + payload,
    });

    async function pending() {
        const tasks = [];
        for await (const task of documents.prototypeTasks()) tasks.push(task);
        return tasks;
    }

    const [task] = await pending();
    assert.equal(task.name, 'Original task');
    assert.equal(task.notes, 'keep this');
    await task.markImported();
    assert.deepEqual(await pending(), []);
    assert.equal(store.data.get(task.subject)[description], 'focus-imported-task/v1:' + payload);
});
