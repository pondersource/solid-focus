import { defineRoutes } from '@aerogel/plugin-routing';

import Workspaces from '@/services/Workspaces';

import Landing from './landing/Landing.vue';
import { workspaceRoute } from './workspace/routing';

export { bindings } from './workspace/routing';

export const routes = defineRoutes([
    {
        name: 'home',
        path: '/',
        component: Landing,
        beforeEnter: () => Workspaces.open(),
    },
    workspaceRoute,
]);
