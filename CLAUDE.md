# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

This is the `coldfusion` VS Code extension (CFML language support, publisher `ilich8086`). The README marks the project as **discontinued** and points users to `KamasamaK/vscode-cfml`. Expect only small maintenance changes such as merged community PRs.

The toolchain targets current VS Code. It uses TypeScript 7 (the native `tsc`) with `strict` on, `@types/vscode` matching `engines.vscode` (^1.146.0), and `@types/node` ^24, which matches the Node version VS Code's extension host runs on. Don't bump `@types/node` past the Node version that VS Code bundles. Tests run with `@vscode/test-cli` + `@vscode/test-electron` (Mocha, TDD UI). Use Node 24+ for development (`.nvmrc`). The package manager is pnpm, pinned in `packageManager`.

## Commands

- `pnpm install`: `pnpm-workspace.yaml` denies the install scripts of `keytar` and `@vscode/vsce-sign` (`allowBuilds`). Both are `vsce` dependencies used only for `vsce login` and signing, not for packaging. A new dependency with an install script fails the install until it is approved or denied (`pnpm approve-builds`).
- `pnpm run compile`: runs `tsc -p ./`, compiling `src/` into `out/`. The entry point is `out/cfmlMain.js`.
- `pnpm run watch`: incremental build. The "Launch Extension" config in `.vscode/launch.json` uses it as its preLaunchTask.
- `pnpm test`: compiles, then runs `vscode-test`. That uses `.vscode-test.mjs`, downloads VS Code into `.vscode-test/`, and runs `out/test/**/*.test.js`.
- Single test: `pnpm exec vscode-test --grep "<test name>"`. Or use the Extension Test Runner extension (recommended in `.vscode/extensions.json`) to run and debug tests from the Testing view.
- `pnpm run package`: builds a `.vsix` with `@vscode/vsce`. It uses `--no-dependencies`, because vsce's dependency scan calls `npm list` and doesn't understand pnpm's `node_modules` layout. The extension has no runtime dependencies.
- `pnpm run snippets` (Grunt): regenerates snippet data from a [cfdocs](https://github.com/foundeo/cfdocs) checkout, which must be at `../cfdocs` (it reads `data/en/*.json`). It writes `build-snippets-functions.tmp` and `build-snippets-tags.tmp` (both gitignored). You then copy those by hand into `resources/snippets/functions.json` and `resources/snippets/tags.json`. `grunt get-tags` writes a tag-name regex alternation to `get-tags.tmp` for use in the grammar.
- `pnpm run lint`: runs oxlint (`.oxlintrc.json`), with warnings treated as errors. The project uses oxlint instead of ESLint because typescript-eslint requires `typescript` below 6.1 and doesn't work with TypeScript 7.0.
- `pnpm run format` / `pnpm run format:check`: oxfmt (`.oxfmtrc.json`: 4 spaces, 120 columns, double quotes, trailing commas; Prettier-compatible output). Its `ignorePatterns` exclude `resources/`, `syntaxes/`, `themes/` and Markdown, which are generated or third-party data.
- `pnpm run check`: compile + lint + format check. Run it before committing.

## Architecture

The extension has two parts:

1. **Declarative contributions** in `package.json`:
   - the `cfml` language for `.cfm`, `.cfml` and `.cfc`
   - the TextMate grammar `syntaxes/cfml.tmLanguage` (scope `text.html.cfm`, based on `coldfusion.tmbundle`)
   - `cfml.configuration.json` (brackets and comments)
   - the CFML Light and CFML Dark themes in `themes/`
   - commands, keybindings, and the `cfml.snippets.enabled` setting

2. **Runtime code**, with `src/cfmlMain.ts` as the entry point. `activate()` registers:
   - **Context-aware comment toggling**, in `src/editor/commands/{Line,Block}CommentCommand.ts`. It overrides `ctrl/cmd+/` and `shift+alt+a` for CFML files. Each command:
     1. Uses `ScriptContext` (`src/parser/ScriptContext.ts`) to decide whether the cursor is inside `<cfscript>`, `<script>`, `<cfquery>`, or plain tag markup.
     2. Calls `vscode.languages.setLanguageConfiguration("cfml", …)` to swap the comment tokens on the fly: `//` and `/* */` for script, `--` for queries, `<!--- --->` for markup.
     3. Delegates to the built-in `editor.action.commentLine` or `editor.action.blockComment`.

     Line comments in markup are inserted by hand instead. `ScriptContext` is a regex heuristic: it compares the last opening tag with the last closing tag before the position. A file with no `<cf` at all counts as pure script, as in a script-based CFC.
   - **Snippet completion**, in `src/editor/providers/CfmlSnippetsCompletionProvider.ts`, but only if `cfml.snippets.enabled` is on. `CfmlSnippetsDataSource` (`src/data/`) loads `resources/snippets/functions.json` and `tags.json` at runtime, using paths relative to `out/`. It appends the hand-written multi-tag snippets in its `TAG_SNIPPETS` array, such as `cfif/cfelse` and the `cfloop` variants. When the user has already typed `<`, tag snippets drop their leading `<` (issue #32).

## Tests

All tests run inside a real VS Code instance (`pnpm test`). There's one file per unit in `src/test/`.

- The `ScriptContext Tests` suite opens the fixture files `resources/test/ScriptContext/*.cfc` and checks `ScriptContext` at hard-coded line and column positions. If you edit those fixtures, update the positions.
- The other tests use in-memory documents from `src/test/helpers.ts`. `openCfml(text)` and `showCfml(text)` take a `|` marker for the cursor, and two markers for a selection.
- `CommentCommands.test.ts` calls the real `cfml.*` commands. Those delegate to built-in commands that act on the *focused* editor, not on `activeTextEditor`. `showCfml` therefore also runs `workbench.action.focusActiveEditorGroup`. Without it, the tests fail intermittently when the Chat input has focus at startup.
