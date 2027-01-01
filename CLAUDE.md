# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**[CONTRIBUTING.md](CONTRIBUTING.md) is the full developer guide.** It covers setup, every script, the project layout, how the comment commands work, the tests, syncing snippets and grammar with the Lucee docs, packaging, the security audit and commit messages. Keep it up to date when you change any of those. This file lists only what matters most when making changes.

## Project status

This is the `coldfusion` VS Code extension (CFML language support, publisher `ilich8086`). It is in **active development** again; the README says a roadmap is coming soon.

`README.md` is the Visual Studio Marketplace page: keep it user-facing. Developer documentation belongs in `CONTRIBUTING.md`, which `.vscodeignore` excludes from the package. User-visible changes go in `CHANGELOG.md`, which is also shown on the Marketplace.

## Essentials

- pnpm, Node 24+, TypeScript 7 (native `tsc`, `strict`), oxlint and oxfmt. ESLint can't be used: typescript-eslint doesn't support TypeScript 7.0.
- **Before committing, run `pnpm run check` (compile, scripts type-check, lint, format check) and `pnpm test` (unit + VS Code tests).**
- **Commit messages must follow Conventional Commits** (`type(scope): subject`, lowercase subject, no trailing period, header of 100 characters or fewer). The `.githooks/commit-msg` hook runs commitlint and rejects anything else. Never bypass it with `--no-verify`. See CONTRIBUTING.md, "Commit messages", for the types and scopes. Name branches `<type>/<short-description>` (for example `fix/grammar-script-tags`).
- Keep `@types/vscode` in step with `engines.vscode`. Keep `@types/node` at the Node major that VS Code's extension host bundles (24), not the latest.
- `scripts/*.mts` run directly with Node's type stripping, with no build step. Use only erasable TypeScript syntax (no enums, no namespaces, no parameter properties), use `import type` for types, and include the `.mts` extension in relative imports. `scripts/tsconfig.json` enforces this.
- `resources/snippets/*.json`, `resources/docs/lucee.json` and the tag-name list in `syntaxes/cfml.tmLanguage` (the `(cfabort|…)[$\w]*` rule) are generated from the Lucee docs JSON export (https://docs.lucee.org/lucee-docs-json.zip). `pnpm run download:lucee-docs` downloads it into the git-ignored `vendor/lucee-docs/`, then `pnpm run sync:lucee-docs` regenerates the files. Name the docs date and SHA-1 from the sync output in the commit message. Don't hand-edit the generated files: change `scripts/lucee-docs.mts` and run the sync again. Hand-written multi-tag snippets live in `TAG_SNIPPETS` in `src/data/CfmlSnippetsDataSource.ts`.
- **The CFML parser (`src/parser/`) is clean-room.** Build it from the behaviour documents in `docs/parser/lucee-behaviour/`, Lucee's observed behaviour (`pnpm run lucee:probe`), the goldens and the tests. Never read or translate Lucee's Java source. When a behaviour document is wrong, fix the document first. List deliberate differences from Lucee in `docs/parser/deviations.md`. `src/parser/` imports nothing from `vscode` and no Node built-ins (tests may), and it never throws. See CONTRIBUTING.md, "The parser".
- Parser tests run with `pnpm run test:parser`, which compiles and then runs `node --test` on the compiled `out/parser/test/`. The conformance goldens (`resources/test/parser/conformance/*.lucee.json`) come only from `pnpm run conformance:goldens`, which needs Java and downloads a Lucee jar into `vendor/lucee/`. Never edit them by hand. The tests and CI read the committed goldens and never need Java.
- The sync tool is `scripts/sync-lucee-docs.mts`. Its tests must always pass `--out`, `--grammar` and `--docs-out` pointing at temporary files. Otherwise they overwrite the real snippets, grammar and docs file. Unit tests must not touch the network: test the download with `--zip` and archives built in memory.

## Gotchas

- The comment commands decide the context from `window.activeTextEditor`, but the built-in `editor.action.commentLine` / `blockComment` they call act on the *focused* editor. The test helper `showCfml` refocuses the editor group. `.vscode-test.mjs` writes test-profile settings that keep Chat from taking focus at startup. Removing either makes `CommentCommands.test.ts` flaky: all of its delegating tests silently edit nothing.
- `ScriptContext` tests use hard-coded positions in `resources/test/ScriptContext/*.cfc`. Update them if you edit the fixtures.
- `vsce` must run with `--no-dependencies`, because its `npm list` scan breaks on pnpm's `node_modules` layout.
- `pnpm audit` must stay clean. `overrides` in `pnpm-workspace.yaml` force patched versions of vulnerable packages inside the dev tooling, one commented entry per advisory. Don't remove an entry unless `pnpm why` shows the parents now depend on a patched version. See CONTRIBUTING.md, "Security audit".
