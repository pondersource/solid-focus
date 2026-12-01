import type { EngineDocument } from 'soukai';

import Task from '@/models/Task';
import TasksList from '@/models/TasksList';
import Workspace from '@/models/Workspace';
import { DEFAULT_COLOR } from '@/utils/theme';

import { documentKey } from './documents';
import type { DriveDocuments } from './documents';
import { workspaceCollection } from './engine';

type Documents = DriveDocuments<EngineDocument>;

export async function importPrototypeTasks(tasks: ReturnType<Documents['prototypeTasks']>): Promise<void> {
    for await (const task of tasks) {
        const workspaceUrl = workspaceCollection + (await documentKey('workspace:' + task.workspace)) + '/';
        const listUrl = workspaceUrl + (await documentKey('list:' + task.list)) + '/';
        const taskUrl = listUrl + (await documentKey('task:' + task.subject)) + '#it';

        const workspace =
            (await Workspace.find(workspaceUrl)) ??
            (await Workspace.create({ url: workspaceUrl, name: task.workspace, color: DEFAULT_COLOR }));
        const existingList = await TasksList.find(listUrl);
        const list = existingList ?? (await workspace.relatedLists.create({ url: listUrl, name: task.list }));
        if (existingList && !workspace.resourceUrls.includes(listUrl)) {
            await workspace.relatedLists.save(list);
        }

        const existing = await Task.find(taskUrl);
        if (!existing) {
            await list.relatedTasks.create({
                url: taskUrl,
                name: task.name,
                description: task.notes || null,
                dueDate: task.due ? new Date(task.due + 'T00:00:00') : null,
                completedAt: task.done ? new Date() : null,
            });
        } else if (!list.resourceUrls.includes(existing.getDocumentUrl() ?? '')) {
            await list.relatedTasks.save(existing);
        }

        await task.markImported();
    }
}
