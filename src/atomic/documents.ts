const core = 'https://atomicdata.dev/properties/';
const parent = core + 'parent';
const isA = core + 'isA';
const shortname = core + 'shortname';
const description = core + 'description';
const name = core + 'name';
const prefix = 'focus-document/v1\n';
const prototypePrefix = 'focus-task/v1:';
const importedPrototypePrefix = 'focus-imported-task/v1:';
const pageSize = 100;

export interface DriveRow {
    subject: string;
    error?: unknown;
    get(property: string): unknown;
    set(property: string, value: string): void;
    save(): Promise<unknown>;
    destroy(): Promise<void>;
}

export interface DriveStore {
    ui?: {
        getPreferences(): Promise<Record<string, string>>;
        setPreference(key: string, value: string | null): Promise<void>;
    };
    getData(): Promise<{ table?: string; rowClass?: string }>;
    query(options: { property: string; value: string; page: number; pageSize: number }): Promise<string[]>;
    getMany(subjects: string[]): Promise<DriveRow[]>;
    newResource(options: { parent: string; isA: string[]; propVals: Record<string, string> }): Promise<DriveRow>;
}

interface PrototypeTask {
    subject: string;
    name: string;
    workspace: string;
    list: string;
    notes: string;
    due: string;
    done: boolean;
    markImported(): Promise<unknown>;
}

interface DocumentRecord<T> {
    id: string;
    collection: string;
    document: T;
}

export interface DriveDocuments<T> {
    prototypeTasks(): AsyncGenerator<PrototypeTask>;
    read(id: string): Promise<T | undefined>;
    list(collection: string): Promise<Record<string, T>>;
    create(record: DocumentRecord<T>, title: string, alreadyExists: () => Error): Promise<void>;
    update(id: string, change: (document: T) => { document: T; title: string }, notFound: () => Error): Promise<void>;
    delete(id: string, notFound: () => Error): Promise<void>;
}

export async function openDriveDocuments<T extends object>(store: DriveStore): Promise<DriveDocuments<T>> {
    const { table, rowClass } = await store.getData();
    if (!table || !rowClass) throw new Error('Focus needs an Atomic task table.');

    let pending = Promise.resolve();

    async function* rows(property: string, value: string) {
        const seen = new Set<string>();
        for (let page = 0; ; page++) {
            const subjects = await store.query({ property, value, page, pageSize });
            if (!subjects.length) return;
            for (const subject of subjects) {
                if (seen.has(subject)) {
                    throw new Error('The Focus table changed while it was being read. Reload Focus.');
                }
                seen.add(subject);
            }

            const batch = await store.getMany(subjects);
            if (batch.length !== subjects.length || batch.some((row) => row.error)) {
                throw new Error('Atomic could not read the Focus table.');
            }

            for (const row of batch) {
                const classes = row.get(isA);
                if (row.get(parent) === table && Array.isArray(classes) && classes.includes(rowClass)) yield row;
            }

            if (subjects.length < pageSize) return;
        }
    }

    function parse(row: DriveRow): DocumentRecord<T> | undefined {
        const value = row.get(description);
        if (typeof value !== 'string' || !value.startsWith(prefix)) return;

        const record = JSON.parse(value.slice(prefix.length)) as Partial<DocumentRecord<T>> | null;
        if (
            !record ||
            typeof record.id !== 'string' ||
            typeof record.collection !== 'string' ||
            !record.document ||
            typeof record.document !== 'object'
        ) {
            throw new Error('An Atomic row contains an invalid Focus document.');
        }

        return record as DocumentRecord<T>;
    }

    async function find(id: string) {
        const key = await documentKey(id);
        let match: { row: DriveRow; record: DocumentRecord<T> } | undefined;
        for await (const row of rows(shortname, key)) {
            const record = parse(row);
            if (!record || record.id !== id || row.get(shortname) !== key) {
                throw new Error('The Atomic row does not match the Focus document.');
            }
            if (match) throw new Error('The Atomic table contains duplicate Focus documents.');
            match = { row, record };
        }

        return { key, match };
    }

    function serialize(operation: () => Promise<void>) {
        const result = pending.then(operation);
        pending = result.catch(() => undefined);
        return result;
    }

    return {
        async *prototypeTasks(): AsyncGenerator<PrototypeTask> {
            const tasks: PrototypeTask[] = [];
            for await (const row of rows(parent, table)) {
                const data = row.get(description);
                if (typeof data !== 'string' || !data.startsWith(prototypePrefix)) continue;

                const task = JSON.parse(data.slice(prototypePrefix.length)) as Partial<PrototypeTask> | null;
                const title = row.get(name);
                if (
                    !task ||
                    typeof title !== 'string' ||
                    typeof task.workspace !== 'string' ||
                    typeof task.list !== 'string' ||
                    typeof task.notes !== 'string' ||
                    typeof task.due !== 'string' ||
                    typeof task.done !== 'boolean'
                ) {
                    throw new Error('An Atomic row contains an invalid prototype Focus task.');
                }
                tasks.push({
                    ...task,
                    subject: row.subject,
                    name: title,
                    markImported() {
                        row.set(description, importedPrototypePrefix + data.slice(prototypePrefix.length));
                        return row.save();
                    },
                } as PrototypeTask);
            }
            yield* tasks;
        },
        async read(id: string): Promise<T | undefined> {
            await pending;
            return (await find(id)).match?.record.document;
        },
        async list(collection: string): Promise<Record<string, T>> {
            await pending;
            const documents: Record<string, T> = Object.create(null);
            for await (const row of rows(parent, table)) {
                const record = parse(row);
                if (!record || record.collection !== collection) continue;
                if (row.get(shortname) !== (await documentKey(record.id))) {
                    throw new Error('The Atomic row does not match the Focus document.');
                }
                if (record.id in documents) {
                    throw new Error('The Atomic table contains duplicate Focus documents.');
                }
                documents[record.id] = record.document;
            }
            return documents;
        },
        create(record: DocumentRecord<T>, title: string, alreadyExists: () => Error) {
            return serialize(async () => {
                const { key, match } = await find(record.id);
                if (match) throw alreadyExists();
                await store.newResource({
                    parent: table,
                    isA: [rowClass],
                    propVals: {
                        [shortname]: key,
                        [name]: title,
                        [description]: prefix + JSON.stringify(record),
                    },
                });
            });
        },
        update(id: string, change: (document: T) => { document: T; title: string }, notFound: () => Error) {
            return serialize(async () => {
                const { match } = await find(id);
                if (!match) throw notFound();
                const { row, record } = match;
                const { document, title } = change(record.document);
                row.set(name, title);
                row.set(description, prefix + JSON.stringify({ ...record, document }));
                await row.save();
            });
        },
        delete(id: string, notFound: () => Error) {
            return serialize(async () => {
                const { match } = await find(id);
                if (!match) throw notFound();
                await match.row.destroy();
            });
        },
    };
}

export async function documentKey(id: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'));
    return 'focus-' + hex.join('');
}
