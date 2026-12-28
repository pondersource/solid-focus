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
