/* eslint-env browser */
// Storage remains synchronous for Aerogel. Only persistent preferences are
// mirrored through the Atomic host, which scopes them to this app and account.
// The generated Atomic entry calls this after Vite prepends this file.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const focusLoadPreferences = (() => {
    const localEntries = new Map();
    let host;
    for (const property of ['localStorage', 'sessionStorage']) {
        const persistent = property === 'localStorage';
        const entries = persistent ? localEntries : new Map();
        const persist = (key, value) => {
            if (persistent && host) void host.setPreference(key, value).catch(() => undefined);
        };
        const storage = {
            get length() {
                return entries.size;
            },
            getItem: (key) => entries.get(String(key)) ?? null,
            setItem(key, value) {
                const name = String(key);
                const contents = String(value);
                entries.set(name, contents);
                persist(name, contents);
            },
            removeItem(key) {
                const name = String(key);
                entries.delete(name);
                persist(name, null);
            },
            clear() {
                for (const key of entries.keys()) persist(key, null);
                entries.clear();
            },
            key: (index) => Array.from(entries.keys())[index] ?? null,
        };

        Object.defineProperty(window, property, { configurable: true, value: storage });
    }

    return async (ui) => {
        if (typeof ui?.getPreferences !== 'function' || typeof ui?.setPreference !== 'function') return;
        try {
            const saved = await ui.getPreferences();
            for (const [key, value] of Object.entries(saved)) {
                if (typeof value === 'string') localEntries.set(key, value);
            }
            host = ui;
        } catch {
            // Hosts that predate preferences still support this session's UI state.
        }
    };
})();
