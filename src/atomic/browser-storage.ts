import { forceEnv } from '@noeldemartin/utils';

// Aerogel defaults to looking in the top window for Cypress. This bundle
// runs as production in an opaque-origin frame, before any app services boot.
forceEnv('production');

// Aerogel persists UI preferences through the Web Storage API. Give those
// preferences frame-local storage while task documents use the drive engine.
function useFrameStorage(): void {
    for (const property of ['localStorage', 'sessionStorage'] as const) {
        const entries = new Map<string, string>();
        const storage: Storage = {
            get length() {
                return entries.size;
            },
            getItem: (key) => entries.get(String(key)) ?? null,
            setItem: (key, value) => void entries.set(String(key), String(value)),
            removeItem: (key) => void entries.delete(String(key)),
            clear: () => entries.clear(),
            key: (index) => Array.from(entries.keys())[index] ?? null,
        };

        Object.defineProperty(window, property, { configurable: true, value: storage });
    }
}

useFrameStorage();
