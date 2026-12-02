import i18n from '@aerogel/plugin-i18n';
import { App as AerogelApp, Events, bootstrapApplication } from '@aerogel/core';
import { bootModelsFromViteGlob, setEngine } from 'soukai';
import type { EngineDocument } from 'soukai';
import { bootSolidModels } from 'soukai-solid';
import { createApp } from 'vue';
import vivant from 'vivant';

import './src/assets/css/main.css';
import App from './src/App.vue';
import { openDriveDocuments } from './src/atomic/documents';
import type { DriveStore } from './src/atomic/documents';
import { workspaceCollection, driveEngine } from './src/atomic/engine';
import { connectDriveForms } from './src/atomic/forms';
import { importPrototypeTasks } from './src/atomic/import-prototype';
import { driveRouting } from './src/atomic/routing';
import directives from './src/components/directives';
import Workspace from './src/models/Workspace';
import Workspaces from './src/services/Workspaces';
import { globals, services } from './src/services';

declare const focusAtomicCss: string;
declare const focusLoadPreferences: (ui: DriveStore['ui']) => Promise<void>;

export async function view({ root, store }: { root: HTMLElement; store: DriveStore }): Promise<void> {
    await focusLoadPreferences(store.ui);
    const documents = await openDriveDocuments<EngineDocument>(store);
    setEngine(driveEngine(documents));
    bootSolidModels();
    bootModelsFromViteGlob(import.meta.glob(['@/models/*', '!**/*.test.ts'], { eager: true }));
    Workspace.collection = workspaceCollection;
    await importPrototypeTasks(documents.prototypeTasks());

    document.documentElement.classList.add('size-full');
    document.body.className = 'font-onest bg-background flex size-full flex-col text-base leading-tight font-normal text-gray-900 antialiased';
    root.classList.add('min-h-0', 'flex-1', 'overflow-auto');
    const style = document.createElement('style');
    style.textContent = focusAtomicCss;
    document.head.append(style);

    connectDriveForms();
    const app = createApp(App);
    await bootstrapApplication(app, {
        directives,
        services,
        plugins: [i18n({ messages: import.meta.glob('@/lang/*.yaml') }), driveRouting()],
        install(app) {
            app.use(vivant());
            Object.assign(app.config.globalProperties, globals);
        },
    });
    await AerogelApp.ready;
    app.mount(root);
    await Events.emit('application-mounted');
    await Workspaces.open();
}
