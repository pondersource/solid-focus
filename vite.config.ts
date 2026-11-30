import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';

import Aerogel, { AerogelResolver } from '@aerogel/vite';
import Components from 'unplugin-vue-components/vite';
import I18n from '@intlify/unplugin-vue-i18n/vite';
import Icons from 'unplugin-icons/vite';
import IconsResolver from 'unplugin-icons/resolver';
import RekaResolver from 'reka-ui/resolver';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { FileSystemIconLoader } from 'unplugin-icons/loaders';

function isolateDriveEnvironment(): Plugin {
    return {
        name: 'focus-drive-environment',
        enforce: 'pre',
        resolveId(id, importer) {
            if (!importer || importer.endsWith('.css')) return;
            if (id === '@aerogel/plugin-local-first' || id === '@aerogel/plugin-solid') {
                return fileURLToPath(new URL('./src/atomic/no-standalone-storage.ts', import.meta.url));
            }
        },
        transform(source, id) {
            if (!id.includes('/@noeldemartin/utils/')) return;

            // Aerogel reads this dependency's environment during module loading.
            // Probe only the frame's own global when checking for Cypress.
            const code = source.replace(/(['"])Cypress\1\s+in\s+globalThis\.top\b/g, 'false');
            if (code !== source) return { code, map: null };
        },
    };
}

function inlineDriveStyles(): Plugin {
    return {
        name: 'focus-inline-drive-styles',
        generateBundle: {
            order: 'post',
            handler(_, bundle) {
                const entry = bundle['focus-0.2.0.js'];
                if (entry?.type !== 'chunk' || !entry.exports.includes('view')) {
                    this.error('The Focus drive bundle must export view().');
                }

                const styles = Object.values(bundle).filter((file) => file.type === 'asset' && file.fileName.endsWith('.css'));
                if (styles.length !== 1) this.error('The Focus drive bundle must contain one stylesheet.');
                const prelude = readFileSync(new URL('./src/atomic/browser-storage.js', import.meta.url), 'utf8');
                const css = JSON.stringify(String(styles[0].source));
                entry.code = prelude + '\nconst focusAtomicCss = ' + css + ';\n' + entry.code;
                delete bundle[styles[0].fileName];

                const bytes = Buffer.byteLength(entry.code);
                if (bytes > 4 * 1024 * 1024) {
                    this.error(`The Focus bundle is ${bytes} bytes. Atomic catalog modules are limited to 4 MiB.`);
                }

                if (Object.values(bundle).some((file) => file.type === 'chunk' && file !== entry)) {
                    this.error('The Focus drive bundle must not contain extra JavaScript chunks.');
                }
            },
        },
    };
}

export default defineConfig(({ mode }) => {
    const atomic = mode === 'atomic';
    return {
        base: process.env.VITE_BASE_PATH || '/',
        build: atomic ? {
            outDir: 'dist-atomic',
            cssCodeSplit: false,
            assetsInlineLimit: () => true,
            modulePreload: false,
            rollupOptions: {
                input: [fileURLToPath(new URL('./atomic.ts', import.meta.url))],
                preserveEntrySignatures: 'strict',
                output: { inlineDynamicImports: true, entryFileNames: 'focus-0.2.0.js' },
            },
        } : { sourcemap: true },
        test: { exclude: [...configDefaults.exclude, 'acceptance/**'] },
        publicDir: atomic ? false : fileURLToPath(new URL('./src/assets/public/', import.meta.url)),
        plugins: [
            ...(atomic ? [isolateDriveEnvironment(), inlineDriveStyles()] : []),
            Aerogel({
                lib: atomic,
                name: 'Focus',
                description: 'Your distraction-free Task Manager',
                baseUrl: 'https://focus.pondersource.com',
                themeColor: '#0ea5e9',
                icons: {
                    '192x192': 'android-chrome-192x192.png',
                    '512x512': 'android-chrome-512x512.png',
                },
            }),
            Components({
                deep: true,
                dts: 'src/types/components.d.ts',
                resolvers: [AerogelResolver(), IconsResolver({ customCollections: ['app'] }), RekaResolver()],
                dirs: ['src/components', 'src/pages'],
            }),
            I18n({ strictMessage: false, include: fileURLToPath(new URL('./src/lang/**/*.yaml', import.meta.url)) }),
            Icons({
                iconCustomizer(_, __, props) {
                    props['aria-hidden'] = 'true';
                },
                customCollections: {
                    app: FileSystemIconLoader('./src/assets/icons'),
                },
            }),
        ],
        resolve: {
            alias: [
                ...(atomic ? [
                    {
                        find: /^@\/storage$/,
                        replacement: fileURLToPath(new URL('./src/atomic/no-storage.ts', import.meta.url)),
                    },
                    {
                        find: /^eruda(?:-indexeddb)?$/,
                        replacement: fileURLToPath(new URL('./src/atomic/no-debugger.ts', import.meta.url)),
                    },
                    // The same illustrations have AVIF versions. Ship each image once in the iframe.
                    ...['tasks/start', 'tasks/empty', 'workspaces/setup'].map((image) => ({
                        find: `@/assets/img/${image}.png`,
                        replacement: fileURLToPath(new URL(`./src/assets/img/${image}.avif`, import.meta.url)),
                    })),
                ] : []),
                { find: '@', replacement: fileURLToPath(new URL('./src/', import.meta.url)) },
            ],
        },
    };
});
