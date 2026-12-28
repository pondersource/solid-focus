import { requireUrlParentDirectory } from '@noeldemartin/utils';
import type { EngineDocument } from 'soukai';
import type { Operation } from 'soukai-solid';

import { findReplacedEdits, rememberReplacedEdits } from '@/utils/conflicts';

import Model from './Task.schema';

export default class Task extends Model {

    public get completed(): boolean {
        return !!this.completedAt;
    }

    public get important(): boolean {
        return !!this.priority;
    }

    public async toggle(): Promise<void> {
        if (this.completed) {
            await this.update({ completedAt: null });

            return;
        }

        await this.update({ completedAt: new Date() });
    }

    public addHistoryOperations(operations: Operation[]): void {
        const replaced =
            this.tracksHistory() && !this.isSoftDeleted()
                ? findReplacedEdits(this, operations, ['name', 'description', 'priority', 'dueDate', 'completedAt'])
                : {};

        super.addHistoryOperations(operations);

        rememberReplacedEdits(this, replaced);
    }

    /**
     * Merging leaves out history that both devices recorded. A stored document that still has some of it is only
     * emptied, without the mark that makes other devices delete the task. This counts that history as deleted too.
     */
    protected async deleteModelsFromEngine(models: this[]): Promise<void> {
        const documentUrl = this.requireDocumentUrl();
        const containerUrl = requireUrlParentDirectory(documentUrl);
        const deletedUrls = new Set([...this._removedResourceUrls, ...models.map((model) => model.url)]);

        if (this._removedResourceUrls.length === 0 || !this.tombstone) {
            return super.deleteModelsFromEngine(models);
        }

        const { [documentUrl]: document } = await this.requireEngine().readMany(containerUrl, { $in: [documentUrl] });
        const resources = (document?.['@graph'] ?? []) as { '@id': string }[];

        if (!document || resources.some((resource) => !deletedUrls.has(resource['@id']))) {
            return super.deleteModelsFromEngine(models);
        }

        const tombstone = this.tombstone as unknown as { serializeToJsonLD(options: object): unknown };

        await this.requireEngine().update(containerUrl, documentUrl, {
            $overwrite: { '@graph': [tombstone.serializeToJsonLD({ includeRelations: false })] } as EngineDocument,
        });

        models.forEach((model) => model.setDocumentExists(false));
    }

    protected async beforeSave(): Promise<void> {
        if (this.exists() && !this.name) {
            this.name = this.description ?? 'Unknown';

            delete this.description;
        }

        await super.beforeSave();
    }

}
