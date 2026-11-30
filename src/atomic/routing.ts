import { Router, defineRoutes } from '@aerogel/plugin-routing';
import { UI, bootServices, setMarkdownRouter } from '@aerogel/core';
import type { Plugin } from '@aerogel/core';
import { RouterLink, createMemoryHistory, createRouter } from 'vue-router';

import LandingGetStarted from '@/pages/landing/components/LandingGetStarted.vue';
import { bindings, workspaceRoute } from '@/pages/workspace/routing';

const routes = defineRoutes([
    { name: 'home', path: '/', component: LandingGetStarted },
    workspaceRoute,
]);

export function driveRouting(): Plugin {
    return {
        async install(app) {
            const router = createRouter({ routes, history: createMemoryHistory() });

            UI.registerComponent('router-link', RouterLink);
            Router.use(router, { bindings });
            app.use(router);
            setMarkdownRouter({
                resolve: (route) => router.resolve({ name: route }).href,
                visit: async (route) => void (await router.push({ name: route })),
            });

            await bootServices(app, { $router: Router });
        },
    };
}
