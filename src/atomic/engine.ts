import { DocumentAlreadyExists, DocumentNotFound, EngineHelper } from 'soukai';
import type { Engine, EngineDocument, EngineFilters, EngineUpdates } from 'soukai';

import type { DriveDocuments } from './documents';

export const workspaceCollection = 'https://focus.storage.pondersource.invalid/tasks/';

export function driveEngine(documents: DriveDocuments<EngineDocument>): Engine {
    const helper = new EngineHelper();

    return {
        async create(collection, document, id) {
            const key = helper.obtainDocumentId(id);
            await documents.create(
                { collection, id: key, document },
                title(document, key),
                () => new DocumentAlreadyExists(key),
            );
            return key;
        },
        async readOne(collection, id) {
            const document = await documents.read(id);
            if (!document) throw new DocumentNotFound(id, collection);
            return document;
        },
        async readMany(collection, filters?: EngineFilters) {
            return helper.filterDocuments(await documents.list(collection), filters);
        },
        update(collection, id, updates: EngineUpdates) {
            return documents.update(
                id,
                (document) => {
                    helper.updateAttributes(document, updates);
                    return { document, title: title(document, id) };
                },
                () => new DocumentNotFound(id, collection),
            );
        },
        delete(collection, id) {
            return documents.delete(id, () => new DocumentNotFound(id, collection));
        },
    };
}

function title(document: EngineDocument, id: string): string {
    if (Array.isArray(document['@graph'])) {
        for (const node of document['@graph']) {
            if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
            const resource = node as EngineDocument;
            const label = resource.name ?? resource['rdfs:label'] ?? resource['https://schema.org/name'];
            if (typeof label === 'string' && label) return label;
        }
    }

    const path = id.replace(/[#?].*$/, '').replace(/\/$/, '');
    return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)) || 'Focus document';
}
