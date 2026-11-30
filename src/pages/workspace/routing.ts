import { defineRouteBindings } from '@aerogel/plugin-routing';
import type { AerogelRoute } from '@aerogel/plugin-routing';

import Workspaces from '@/services/Workspaces';
import { listName } from '@/utils/display';
import type TasksList from '@/models/TasksList';
import type WorkspaceModel from '@/models/Workspace';

import Workspace from './Workspace.vue';

export const bindings = defineRouteBindings({
    workspace(slug) {
        return Workspaces.all.find((model) => model.slug === slug) ?? null;
    },
    async list(slug, { workspace }: { workspace?: WorkspaceModel }) {
        const lists = await workspace?.loadRelationIfUnloaded<TasksList[]>('lists');

        return lists?.find((model) => model.slug === slug);
    },
});

export const workspaceRoute = {
    name: 'workspace',
    path: '/:workspace/:list?',
    component: Workspace,
    title(params) {
        const { workspace, list } = params as { list?: TasksList; workspace: WorkspaceModel };
        const pageList = list ?? workspace;

        return pageList && listName(pageList);
    },
} satisfies AerogelRoute;
