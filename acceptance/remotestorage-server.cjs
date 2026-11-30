const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const account = {
    origin: 'http://localhost:4014',
    username: 'focus-test',
    password: 'focus-test-password',
};

module.exports = account;

if (require.main === module) {
    boot().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}

async function boot() {
    const Armadietto = require(process.env.FOCUS_ARMADIETTO_MODULE);
    const path = mkdtempSync(join(tmpdir(), 'focus-remotestorage-'));
    process.once('exit', () => rmSync(path, { recursive: true, force: true }));

    const store = new Armadietto.FileTree({ path });
    await store.createUser({
        username: account.username,
        email: 'focus-test@example.test',
        password: account.password,
    });

    const server = new Armadietto({
        store,
        http: { host: '127.0.0.1', port: Number(new URL(account.origin).port) },
    });
    await server.boot();
}
