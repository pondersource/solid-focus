import Model from './Task.schema';

export default class Task extends Model {

    public static onCompletionChanged?: (task: Task) => void;

    public get completed(): boolean {
        return !!this.completedAt;
    }

    public get important(): boolean {
        return !!this.priority;
    }

    public async toggle(): Promise<void> {
        await this.update({ completedAt: this.completed ? null : new Date() });
        Task.onCompletionChanged?.(this);
    }

    protected async beforeSave(): Promise<void> {
        if (this.exists() && !this.name) {
            this.name = this.description ?? 'Unknown';

            delete this.description;
        }

        await super.beforeSave();
    }

}
