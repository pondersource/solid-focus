# Notes on Focus

What is specific to this app. The rules that all our forks share are in
[AGENTS.md](AGENTS.md).

- **Upstream:** [NoelDeMartin/solid-focus](https://github.com/NoelDeMartin/solid-focus)
- **Live site:** <https://focus.pondersource.com>, published on every push to
  `main` (`.github/workflows/pages.yml`)
- **Translations:** see
  [docs/contributing-translations.md](docs/contributing-translations.md)

## Checks

Run `pnpm install --frozen-lockfile` with the Node.js version that
`.github/workflows/ci.yml` uses.

- `pnpm lint`
- `pnpm test:ci`
- `pnpm build`
- `pnpm build:atomic`, then `node --test acceptance/atomic-documents.test.mjs`
  and `node acceptance/atomic-frame.test.mjs` for the Atomic version
- `pnpm exec playwright test --config acceptance/stand-in.config.cjs` runs
  `stand-in.spec.cjs`, which replaces rs.js with
  [acceptance/rs-stub](acceptance/rs-stub/README.md) and needs no storage server
- `pnpm test:acceptance` runs all browser tests. `remotestorage.spec.cjs` uses the
  real rs.js with a local storage server: install `armadietto@0.6.6` outside this
  repository and set `FOCUS_ARMADIETTO_MODULE` to its folder. `lws.spec.cjs` needs
  the servers of `.github/workflows/lws-acceptance.yml`
