import { Cloud } from '@aerogel/plugin-local-first';
import { Events, UI, translate } from '@aerogel/core';
import { requireUrlParentDirectory, urlRoute } from '@noeldemartin/utils';
import { isContainer } from 'soukai-solid';
import type { SolidModel } from 'soukai-solid';
import type { ToastOptions } from '@aerogel/core';

import Task from '@/models/Task';
import Workspaces from '@/services/Workspaces';
import { replacedEdits } from '@/utils/conflicts';
import type TasksList from '@/models/TasksList';

type StoredResource = { url?: string; resource?: { triples?: string[] } };

export interface StorageChange {
    origin: string;
    oldValue?: StoredResource;
    newValue?: StoredResource;
}

export interface StorageEvents {
    onChange(listener: (change: StorageChange) => void): void;
    onSyncDone(listener: () => void): void;
}

const TOMBSTONE = '<https://vocab.noeldemartin.com/crdt/Tombstone>';
const NOTICE_DURATION = 30_000;
const MAX_RETRIES = 3;
const isTombstone = (value?: StoredResource) => !!value?.resource?.triples?.some((line) => line.includes(TOMBSTONE));

let storageChanged = false;
let syncAgain = false;
let retrying = false;
let retries = 0;
let editedDocuments = new Set<string>();
const conflictingDocuments = new Set<string>();
const undoneDeletions = new Set<string>();
const editedWhileSyncing = new Map<string, string>();

function notify(message: string, useMine?: () => unknown): void {
    const options: ToastOptions & { duration: number } = {
        duration: NOTICE_DURATION,
        actions: useMine && [{ label: translate('conflict.useMine'), dismiss: true, click: useMine }],
    };

    UI.toast(message, options);
}

function sync(): void {
    // Aerogel ignores this while it is syncing, and may have read the changed document already.
    syncAgain = Cloud.syncing;
    Cloud.sync();
}

async function findList(documentUrl: string): Promise<TasksList | undefined> {
    const parentUrl = requireUrlParentDirectory(documentUrl);

    for (const workspace of Workspaces.all) {
        const lists = (await workspace.loadRelationIfUnloaded<TasksList[]>('lists')) ?? [];
        const list = [workspace, ...lists].find(({ url }) => url === parentUrl);

        if (!list) continue;

        await list.loadRelationIfUnloaded('tasks');

        return list;
    }
}

/** Its address stays marked as deleted, so the task comes back as a new one in the same list. */
async function restoreTask(task: Task, documentUrl: string): Promise<void> {
    const list = await findList(documentUrl);

    await list?.relatedTasks.create({
        name: task.name,
        description: task.description,
        priority: task.priority,
        dueDate: task.dueDate,
        completedAt: task.completedAt,
    });
}

async function notifyUndoneDeletion(documentUrl: string): Promise<void> {
    const list = await findList(documentUrl);
    const task = list?.tasks?.find((model) => model.getDocumentUrl() === documentUrl && !model.isSoftDeleted());

    task && notify(translate('conflict.changed', { title: task.name }), () => task.softDelete());
}

function onStorageChange({ origin, oldValue, newValue }: StorageChange): void {
    if (origin !== 'remote' && origin !== 'conflict') return;

    storageChanged = true;

    if (origin !== 'conflict' || !oldValue?.url) return;

    if (!isTombstone(oldValue)) conflictingDocuments.add(oldValue.url);
    else if (newValue && !isTombstone(newValue)) undoneDeletions.add(oldValue.url);
}

async function onSyncCompleted(): Promise<void> {
    for (const { model, values } of replacedEdits.values()) {
        const title = String(model.getAttribute('name') ?? values.name);

        notify(translate('conflict.changed', { title }), () => model.update(values));
    }

    for (const documentUrl of undoneDeletions) notifyUndoneDeletion(documentUrl);

    replacedEdits.clear();
    editedDocuments.clear();
    undoneDeletions.clear();

    const editedDocumentUrls = [...editedWhileSyncing];

    editedWhileSyncing.clear();

    if (Cloud.syncJob?.cancelled) {
        syncAgain = false;

        return;
    }

    // The sync may have been past these documents already, and have marked them as sent.
    for (const [documentUrl, collection] of editedDocumentUrls) {
        await Cloud.getDocumentsCache().forget(collection, documentUrl);

        syncAgain = true;
    }

    // Aerogel does not queue changes made in the last moments of a sync. A document with an error stays unsent,
    // so this gives up after a few times, until something else starts a sync.
    const hasUnsent = Cloud.dirty && !Cloud.syncError && retries < MAX_RETRIES;

    if (!hasUnsent && !syncAgain) return;

    retrying = true;
    retries++;
    sync();
}

/**
 * When a list and a new task in it are both waiting, Aerogel saves the task with the list and then by itself.
 * The second one gets another address, so the task shows up twice. Its queue tries to leave out such tasks, but
 * misses them when it has another instance of the same task.
 */
function skipTasksOfUnsentLists(): void {
    const withoutContained = (models: SolidModel[]) => {
        const lists = models.filter((model) => isContainer(model));

        return models.filter((model) => !lists.some((list) => list !== model && model.url.startsWith(list.url)));
    };

    const cloud = Cloud as unknown as {
        getDirtyLocalModels(): SolidModel[];
        syncIfOnline(config?: unknown): Promise<void>;
    };
    const getDirtyLocalModels = cloud.getDirtyLocalModels.bind(Cloud);
    const syncIfOnline = cloud.syncIfOnline.bind(Cloud);

    cloud.getDirtyLocalModels = () => withoutContained(getDirtyLocalModels());
    cloud.syncIfOnline = (config) =>
        syncIfOnline(Array.isArray(config) ? withoutContained(config as SolidModel[]) : config);
}

/**
 * Aerogel remembers which documents did not change in the storage, and reads those from its own copy. An edit
 * takes a document off that list, but only for the next sync of everything. The sync of just that document, which
 * comes first, then compares the edit with itself and takes it as sent. This makes the edit count at once.
 */
function sendEditsOfUnchangedDocuments(): void {
    const getDocumentsCache = Cloud.getDocumentsCache.bind(Cloud);
    const followed = new WeakSet<object>();

    Cloud.getDocumentsCache = () => {
        const cache = getDocumentsCache();

        if (followed.has(cache)) return cache;

        const { active } = cache as unknown as { active: Record<string, boolean> };
        const forget = cache.forget.bind(cache);

        cache.forget = async (collection, id) => {
            delete active[`${collection}-${id}`];

            if (Cloud.syncing) editedWhileSyncing.set(id, collection);

            await forget(collection, id);
        };

        followed.add(cache);

        return cache;
    };
}

/**
 * Focus works with its own copy of the tasks. This updates that copy as soon as another device changes the
 * storage, or the connection comes back, and tells when an edit from this device was replaced.
 */
export function followRemoteChanges(events: StorageEvents): void {
    skipTasksOfUnsentLists();
    sendEditsOfUnchangedDocuments();

    events.onChange(onStorageChange);
    events.onSyncDone(() => {
        if (!storageChanged) return;

        storageChanged = false;
        sync();
    });

    // Aerogel's own listener was added earlier, so the cloud is online by now.
    Cloud.booted.then(() => globalThis.addEventListener('online', sync));

    Events.on('cloud:sync-started', () => {
        const dirtyDocuments = Object.keys(Cloud.localModelUpdates).map(urlRoute);

        editedDocuments = new Set([...dirtyDocuments, ...conflictingDocuments]);
        conflictingDocuments.clear();

        if (!retrying) retries = 0;

        retrying = false;
    });
    Events.on('cloud:sync-completed', onSyncCompleted);

    Task.on('deleted', (task) => {
        // By now the task has lost its address.
        const documentUrl = urlRoute(task.url ?? task.getDeletedPrimaryKey() ?? '');

        if (!Cloud.syncing || task.isSoftDeleted() || !editedDocuments.has(documentUrl)) {
            return;
        }

        notify(translate('conflict.deleted', { title: task.name }), () => restoreTask(task, documentUrl));
    });
}
