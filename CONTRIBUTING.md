# Contributing

Thanks for wanting to help. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with what you did, what you expected and what happened instead. Include the database engine
and its version, the Atomiq Studio version (Settings › Updates), and the error text if there was one.
For security problems, see [SECURITY.md](SECURITY.md) instead.

## Building it

You need Node.js 22, Rust (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for
Windows (WebView2 and the MSVC build tools).

```bash
npm install
npm run tauri dev      # the app, rebuilt as you change it
npm run dev            # the interface alone at http://localhost:1420, on a SQLite demo database in the browser
```

The first build compiles DuckDB and SQLite into the app and takes about ten minutes; later ones are quick.

## Tests

```bash
npm test                   # interface unit tests
cd src-tauri && cargo test # backend tests
npm run test:integration   # the interface's SQL against real servers
```

`npm run test:integration` always runs against SQLite and DuckDB files. For the servers, set
`ATOMIQ_TEST_MARIADB`, `ATOMIQ_TEST_MYSQL`, `ATOMIQ_TEST_PG` and `ATOMIQ_TEST_MSSQL` to
`user:password@host:port` (see the [README](README.md#development)). CI runs all of them, against every engine
in Docker, on each push and pull request, so you don't need every server installed to contribute.

## Changes

- Keep a pull request to one thing, and say what it changes for someone using the app.
- Add or update tests with the change. Dialect SQL has unit tests next to it in `src/lib/dialects/`; anything
  that runs SQL against a server belongs in `src/integration/` as well.
- Format TypeScript with Prettier at a width of 150 (`npx prettier --print-width 150 --write <files>`), and
  Rust with `cargo fmt`.
- `npm run build` must pass: it type-checks everything.
- Words in the interface are short and plain: say what happens, not how it's implemented. Buttons are verbs.
- Interface text goes through `t("English text")` (`src/lib/i18n.ts`), with `{0}`, `{1}` for values and `tx()`
  when a sentence holds an element such as a bold name. Write whole sentences, never English pieces glued
  together, and add the German, Spanish and French in `src/lib/de.ts`, `es.ts` and `fr.ts`: the test in
  `src/lib/i18n.test.ts` fails when one is missing. A new error message from the Rust side goes in
  `src/lib/backendText.ts` as well.
- New features go in [CHANGELOG.md](CHANGELOG.md) under *Unreleased* and, if they're on the roadmap, in
  [ROADMAP.md](ROADMAP.md). If they change how something is used, update the manual in `docs/` too (all four
  languages: the test in `src/components/HelpDialogs.test.ts` checks that they have the same chapters).

## Releases

Maintainers release by adding the version's section to `CHANGELOG.md`, setting the same version in
`package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, and pushing a tag `v<version>`. The
release workflow builds and signs the installer and publishes it with the changelog section as its notes.

By contributing you agree that your work is published under the [MIT License](LICENSE).
