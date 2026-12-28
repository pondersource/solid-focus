// Runs only the tests with the stand-in for rs.js, so without any storage server.
const { defineConfig } = require('@playwright/test');
const shared = require('./playwright.config.cjs');
const url = 'http://localhost:8230/solid-focus/';

module.exports = defineConfig({
    ...shared,
    testMatch: 'stand-in.spec.cjs',
    use: { ...shared.use, baseURL: url },
    webServer: {
        command: 'VITE_BASE_PATH=/solid-focus/ pnpm dev --host 127.0.0.1 --port 8230 --strictPort',
        cwd: '..',
        url,
        reuseExistingServer: !process.env.CI,
    },
});
