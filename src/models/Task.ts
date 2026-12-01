import { Events } from '@aerogel/core';

import Model from './Task.schema';

declare module '@aerogel/core' {
    export interface EventsPayload {
        'focus:task-completion-changed': Task;
    }
}

export default class Task extends Model {

    public get completed(): boolean {
        return !!this.completedAt;
    }

    public get important(): boolean {
        return !!this.priority;
    }

    public async toggle(): Promise<void> {
        await this.update({ completedAt: this.completed ? null : new Date() });
        await Events.emit('focus:task-completion-changed', this);
    }

    protected async beforeSave(): Promise<void> {
        if (this.exists() && !this.name) {
            this.name = this.description ?? 'Unknown';

            delete this.description;
        }

        await super.beforeSave();
    }

}
