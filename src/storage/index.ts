import { Authenticator, Solid } from '@aerogel/plugin-solid';
import { Cloud } from '@aerogel/plugin-local-first';
import { Events } from '@aerogel/core';
import { SolidEngine } from 'soukai-solid';
import { fetchLoginUserProfile } from '@noeldemartin/solid-utils';
import type { AuthSession } from '@aerogel/plugin-solid';
import type { SolidUserProfile } from '@noeldemartin/solid-utils';

import Task from '@/models/Task';
import TasksList from '@/models/TasksList';
import Workspace from '@/models/Workspace';
import Workspaces from '@/services/Workspaces';
import type { FocusModels, FocusStorage } from './task-formats';
import { followRemoteChanges } from './remote-changes';
import { guestData } from './guest-handoff';
import type { StorageChange } from './remote-changes';

type TasksApi = {
    nativeSolidDocuments?: boolean;
    root: string;
    webId: string;
    fetch: typeof fetch;
    openFocus(models: FocusModels): FocusStorage;
};
type Connection = {
    api: TasksApi;
    ready: Promise<void>;
    restore(): Promise<SolidUserProfile | null>;
    onUser(listener: (user: SolidUserProfile | null) => void): () => void;
    fetch: typeof fetch;
    open(): void;
    disconnect(): void;
    rs: {
        connected: boolean;
        backend: string;
        tasks: { onChange(listener: (change: StorageChange) => void): void };
        on(event: 'sync-done', listener: () => void): void;
        setBackend(name: string): void;
        solid: { setAuthURL(url: string): void; connect(): Promise<void> };
    };
};
const runtime = globalThis as typeof globalThis & {
    RemoteStorage: unknown;
    Widget: unknown;
    PonderSourceDomains: {
        Tasks: unknown;
        connectApp(module: unknown, options: object): Connection;
    };
    ponderStorage: Connection;
};

export const storage = runtime.PonderSourceDomains.connectApp(runtime.PonderSourceDomains.Tasks, {
    RemoteStorage: runtime.RemoteStorage,
    Widget: runtime.Widget,
    nativeSolid: true,
    widgetOptions: { guestData, skipInitial: false, leaveOpen: false },
    apiKeys: {
        googledrive: '682507954614-erhifm4fj4dt7ft6duto0smcp54fmi6i.apps.googleusercontent.com',
        dropbox: 'gaezgoax9khjilj',
        onedrive: '580dcb92-f05e-4ec9-ac33-48f005b8bd01',
    },
});
runtime.ponderStorage = storage;

followRemoteChanges({
    onChange: (listener) => storage.rs.tasks.onChange(listener),
    onSyncDone: (listener) => storage.rs.on('sync-done', listener),
});

const CONNECTION_INTENT = 'solid-focus:storage-connection-requested';
let restoringConnection = true;
const shouldRestoreAccount = () => Solid.autoReconnect || sessionStorage.getItem(CONNECTION_INTENT) === 'true';

// The upstream task/sidebar panels are fixed to the viewport. Keep their lower
// edge above the widget's real layout area as its state and size change.
const storageHost = document.getElementById('storage-widget');

if (storageHost) {
    storageHost.addEventListener(
        'click',
        (event) => {
            if (!(event.target instanceof Element)) return;

            if (event.target.closest('.rs-disconnect') && Solid.hasLoggedIn()) {
                // Logging out removes the tasks from this device, so Focus asks before the widget disconnects.
                event.stopPropagation();
                logout().catch(showStorageError);

                return;
            }

            if (event.target.closest('[class*="rs-choose-"], .rs-connect, .rs-solid-connect, .rs-lws-connect')) {
                sessionStorage.setItem(CONNECTION_INTENT, 'true');
            }
        },
        true,
    );
    new ResizeObserver(() => {
        document.documentElement.style.setProperty('--storage-control-height', `${storageHost.offsetHeight}px`);
    }).observe(storageHost);
}

async function logout(): Promise<void> {
    await Solid.logout();

    // Without an open session, Solid.logout() leaves the storage connected.
    if (!Solid.hasLoggedIn()) storage.disconnect();
}

/** Open after the originating click has passed the widget's outside-click listener. */
export function openStorage(): void {
    sessionStorage.setItem(CONNECTION_INTENT, 'true');
    setTimeout(() => {
        storage.open();
        if (!storage.rs.connected || Solid.isLoggedIn()) return;

        storage
            .restore()
            .then((user) => user && Solid.login(user.webId, { authenticator: 'remotestorage', loading: false }))
            .catch(showStorageError);
    }, 0);
}

/**
 * A folder of the Community Solid Server keeps its ETag when a document in it changes. The browser then goes on
 * using the old listing, and Focus reads there which tasks changed.
 */
const fetchFresh: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);

    return storage.fetch(input, url.endsWith('/') ? { ...init, cache: 'no-store' } : init);
};

export class RemoteStorageAuthenticator extends Authenticator {

    private pending?: (session: AuthSession) => void;
    private context?: TasksApi;

    public async login(loginUrl: string): Promise<AuthSession> {
        const user = await storage.restore();

        if (user) return this.activate(user);

        // Existing Solid deep links/account dialogs still use the backend's native
        // rs.js connection flow. The main connect action opens the full widget.
        const pending = new Promise<AuthSession>((resolve) => (this.pending = resolve));

        storage.rs.setBackend('solid');
        storage.rs.solid.setAuthURL(loginUrl);

        try {
            await storage.rs.solid.connect();
        } catch (error) {
            this.pending = undefined;
            throw error;
        }

        return pending;
    }

    public async logout(): Promise<void> {
        storage.disconnect();
        this._engine = undefined;
        this.context = undefined;

        await this.endSession();
    }

    public async connected(user: SolidUserProfile): Promise<boolean> {
        if (!this.pending) return false;

        const resolve = this.pending;

        this.pending = undefined;
        resolve(await this.activate(user));

        return true;
    }

    protected async restoreSession(): Promise<void> {
        const user = await storage.restore();

        if (user) {
            if (shouldRestoreAccount()) await this.activate(user);

            return;
        }

        // Aerogel retries the saved login URL as a Solid issuer when this
        // authenticator cannot restore it. Adapter identities only work
        // with a connected backend, such as LWS after interactive sign-in, or Atomic once
        // it has restored its connection. Failing the session prevents that retry and keeps
        // the profile, which Focus needs to open the workspaces already on this device.
        if (Solid.previousSession?.loginUrl === storage.api.webId) {
            await this.failSession(storage.api.webId, 'Connect your storage again to keep syncing');
        }
    }

    private async activate(user: SolidUserProfile): Promise<AuthSession> {
        const api = storage.api;

        if (api.webId !== user.webId) throw new Error('The storage connection changed while opening the workspace');
        if (this.context === api && Solid.session?.authenticator === this) return Solid.session;

        this._engine = api.nativeSolidDocuments
            ? new SolidEngine(fetchFresh)
            : (api.openFocus({ Task, TasksList, Workspace, SolidEngine } as unknown as FocusModels)
                .engine as SolidEngine);

        await this.initAuthenticatedFetch(storage.fetch);

        if (api.nativeSolidDocuments) {
            // Preserve the Pod's existing type-index/profile pointers. The connector's
            // minimal identity must not make Soukai create a replacement type index.
            const profile = await fetchLoginUserProfile(user.webId, { fetch: storage.fetch, required: true });

            user = { ...user, ...profile, storageUrls: [api.root], writableProfileUrl: user.writableProfileUrl };
            Solid.setState({ profiles: { ...Solid.profiles, [user.webId]: user } });
        } else {
            // The adapter already supplies the profile for its virtual Pod.
            // Avoid Aerogel refreshing it before emitting the cloud login event.
            Solid.setState({ staleProfiles: Solid.staleProfiles.filter((webId) => webId !== user.webId) });
        }

        this.context = api;

        const session = await this.startSession({ user, loginUrl: user.webId });

        sessionStorage.removeItem(CONNECTION_INTENT);

        return session;
    }

}

export const authenticator = new RemoteStorageAuthenticator();
let changingAccount = Promise.resolve();

storage.onUser((user) => {
    const restored = restoringConnection;

    changingAccount = changingAccount
        .then(async () => {
            await Solid.booted;

            if (!user) {
                if (Solid.isLoggedIn()) await Solid.logout(true);

                return;
            }

            if (restored && !shouldRestoreAccount()) return;
            if (await authenticator.connected(user)) return;
            if (Solid.isLoggedIn() && Solid.user.webId === user.webId) return;

            Solid.setState({ profiles: { ...Solid.profiles, [user.webId]: user } });

            await Solid.login(user.webId, { authenticator: 'remotestorage', loading: false });

            if (!restored) await startSyncing();
        })
        .catch(showStorageError);
});

/**
 * Aerogel prepares its cloud and syncs while booting with an account. A storage that connects
 * or is restored later, such as Atomic, has missed that. Existing local workspaces are left to
 * the cloud setup screen, which asks before uploading them.
 */
async function startSyncing(): Promise<void> {
    if (!Cloud.ready && Workspaces.all.length === 0) {
        await Events.emit('cloud:ready');

        Cloud.setState({ ready: true });
    }

    await Cloud.sync();

    if (Workspaces.all.length === 0) await Events.emit('landing:get-started');
}

const refreshUserProfile = Solid.refreshUserProfile.bind(Solid);

/**
 * The Synchronize button of Aerogel reads the profile again. The adapter made the profile of its virtual Pod, so
 * there is nothing new in it, and Aerogel refuses it because it is not a complete Solid profile.
 */
Solid.refreshUserProfile = async () => {
    if (Solid.user?.webId === storage.api.webId && !storage.api.nativeSolidDocuments) return;

    await refreshUserProfile();
};

declare module '@aerogel/plugin-solid' {
    interface Authenticators {
        remotestorage: RemoteStorageAuthenticator;
    }
}

/** Restore the widget identity before Cloud chooses its collections or mounts the UI. */
export async function restoreStorageConnection(): Promise<void> {
    try {
        const user = await storage.restore();

        await changingAccount;
        if (!user || Solid.isLoggedIn() || !shouldRestoreAccount()) return;

        Solid.setState({ profiles: { ...Solid.profiles, [user.webId]: user } });
        await Solid.login(user.webId, { authenticator: 'remotestorage', loading: false });
    } finally {
        restoringConnection = false;
    }
}

function showStorageError(error: unknown): void {
    const alert = document.createElement('p');

    alert.setAttribute('role', 'alert');
    const message = error instanceof Error ? error.message : String(error);

    alert.textContent = `Storage could not be opened: ${message}`;
    document.getElementById('storage-widget')?.append(alert);
}
