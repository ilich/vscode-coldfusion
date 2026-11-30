# Contributing

This guide covers working on the extension: setup, building, testing, syncing the CFML snippets and grammar with cfdocs, and packaging. The user-facing documentation is in [README.md](README.md), which is also the Visual Studio Marketplace page, so keep development notes here.

## Prerequisites

- **Node.js 24 or newer.** `.nvmrc` pins the major version (`nvm use`). The build scripts in `scripts/` run TypeScript directly with Node's built-in type stripping, so they need Node 24.
- **pnpm**, the version pinned in `package.json` (`packageManager`). With Corepack: `corepack enable`.
- **VS Code 1.146 or newer** to run the extension (`engines.vscode`).

## Setup

```sh
pnpm install
```

[cfdocs](https://github.com/foundeo/cfdocs), the source of the snippets and the grammar's tag names, is a git submodule at `vendor/cfdocs`. You need it only to sync the snippets and grammar, so a plain `git clone` leaves it empty. To fetch it, clone with `git clone --recurse-submodules`, or run this in an existing clone:

```sh
git submodule update --init vendor/cfdocs
```

`vendor/` is excluded from the package, lint and formatting.

`pnpm-workspace.yaml` denies the install script of `@vscode/vsce-sign` (`allowBuilds`). It comes with `@vscode/vsce`, is used only for package signing, and packaging works without it. If you add a dependency that has an install script, `pnpm install` stops until you approve or deny it with `pnpm approve-builds`.

## Toolchain

| Tool | Purpose | Config |
| --- | --- | --- |
| TypeScript 7 (native `tsc`) | Compiles `src/` to `out/` (strict mode) and type-checks `scripts/` | `tsconfig.json`, `scripts/tsconfig.json` |
| `@types/vscode` | VS Code API types. Keep it in step with `engines.vscode`. | `package.json` |
| `@types/node` ^24 | Matches the Node version that VS Code's extension host runs. Don't bump it past the Node version VS Code bundles. | `package.json` |
| `@vscode/test-cli` + `@vscode/test-electron` | Run the extension tests in a downloaded VS Code | `.vscode-test.mjs` |
| `node:test` | Unit tests for the build scripts. Built into Node, no dependency. | — |
| oxlint | Linting. Warnings fail the build. | `.oxlintrc.json` |
| oxfmt | Formatting (Prettier-compatible) | `.oxfmtrc.json` |
| `@vscode/vsce` 4 | Packaging and publishing | `.vscodeignore` |

ESLint isn't used because typescript-eslint requires a `typescript` package older than 6.1 and can't run alongside TypeScript 7.0.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm run compile` | Compiles `src/` into `out/`. The extension entry point is `out/cfmlMain.js`. |
| `pnpm run watch` | Incremental compile. The **Launch Extension** debug config starts it automatically. |
| `pnpm test` | Runs all tests: `test:unit`, then `test:vscode`. |
| `pnpm run test:unit` | Unit tests for `scripts/` (`node --test`): the cfdocs sync and the grammar. Fast. The grammar tests use the VS Code copy in `.vscode-test/` and download it on the first run. |
| `pnpm run test:vscode` | Compiles, then runs the extension tests inside VS Code. The first run downloads VS Code into `.vscode-test/`. |
| `pnpm run lint` | oxlint over the whole repository. |
| `pnpm run format` | Formats files in place with oxfmt. |
| `pnpm run format:check` | Reports files that aren't formatted, without changing them. |
| `pnpm run typecheck:scripts` | Type-checks `scripts/`. |
| `pnpm run check` | Compile + scripts type-check + lint + format check. **Run it before committing.** |
| `pnpm run package` | Builds `coldfusion-<version>.vsix`. |
| `pnpm run sync:cfdocs` | Syncs both the snippets and the grammar's tag names with cfdocs (see [Syncing with cfdocs](#syncing-with-cfdocs)). |
| `pnpm run snippets` | Syncs only the snippet files. |
| `pnpm run grammar` | Syncs only the tag names in the grammar. |

oxfmt doesn't format `resources/`, `syntaxes/` or Markdown files. Those are generated or third-party data, and reformatting them would only add noise to diffs.

## Project layout

```
src/
  cfmlMain.ts                 Extension entry point: registers commands and the completion provider
  parser/ScriptContext.ts     Decides whether a position is in <cfscript>, <script>, <cfquery> or markup
  editor/commands/            The context-aware "CFML: Toggle Comment" command
  editor/providers/           Snippet completion provider
  data/                       Loads resources/snippets/*.json and adds hand-written multi-tag snippets
  test/                       Extension tests (run inside VS Code)
scripts/
  cfdocs.mts                  Turns cfdocs data into snippets and grammar tag names (pure functions)
  sync-cfdocs.mts             Command-line entry point: pnpm run sync:cfdocs / snippets / grammar
  cfdocs.test.mts             Unit tests for the two files above
  grammar-harness.mts         Tokenizes CFML with the real grammar, for the grammar tests
  grammar.test.mts            Grammar tests: checks the scopes of tokens in small CFML samples
resources/snippets/           Generated function and tag snippets shipped with the extension
resources/test/               Test fixtures
syntaxes/cfml.tmLanguage      TextMate grammar (based on coldfusion.tmbundle). Any color theme works with it.
cfml.configuration.json       Brackets, auto-closing pairs and default comment tokens
vendor/cfdocs/                cfdocs git submodule: the source of the snippets and grammar tag names
.github/workflows/ci.yml      CI: lint and tests on every pull request
```

The grammar doesn't carry its own JavaScript or SQL grammar. `<script>` blocks include VS Code's built-in `source.js`, and `<cfquery>` bodies and SQL strings in CFScript include `source.sql`. CFML still works inside them through the `injections` dictionary at the top of `syntaxes/cfml.tmLanguage`:

- **`<script>`:** CFML tags are injected into every block, and `#expressions#` only into blocks inside `<cfoutput>` (scope `meta.embedded.block.js.cfml.cfoutput`), so `$("#id")` stays plain JavaScript elsewhere.
- **SQL:** each region's own patterns color CFML tags and `#expressions#`. The injections replace the SQL string rules with ones that allow `#expressions#`. A CFScript string only gets the rule for the other quote character.
- **Selectors:** injections use left priority (`L:`), so they beat the embedded grammar, and the end pattern of the enclosing rule too. That's why every selector excludes CFML tags, strings, comments and `#…#` expressions, and why no injection matches `</cfquery>` or a closing quote. Otherwise blocks run away. The grammar tests check that each block ends.

### How the comment command works

`cfml.toggleComment` (`Ctrl/Cmd+/`) replaces the default Toggle Line Comment for CFML files. Without a selection it toggles a line comment on the current line. With a selection it toggles a block comment around exactly the selected text.

1. The command uses `ScriptContext` to find out whether the cursor is in script (`<cfscript>`, `<script>`, or a CFC with no tags at all), in a query (`<cfquery>`), or in tag markup. `ScriptContext` is a regular-expression heuristic: it compares the last opening tag with the last closing tag before the cursor.
2. It sets the comment tokens for the `cfml` language on the fly with `vscode.languages.setLanguageConfiguration`: `//` and `/* */` for script, `--` and `/* */` for queries, `<!--- --->` for markup.
3. It then runs VS Code's built-in `editor.action.commentLine` (no selection) or `editor.action.blockComment` (selection). For a line comment in markup it sets only the `<!--- --->` block comment, with no line comment. VS Code's Toggle Line Comment then wraps the line in a block comment and removes it again, as it does for HTML.

The built-in commands act on the editor that has **keyboard focus**, while `ScriptContext` reads `window.activeTextEditor`. These are the same editor when you use the keyboard shortcut. They can differ if focus is elsewhere, for example in the Chat input.

## Running and debugging

Open the folder in VS Code and press **F5** (**Launch Extension**). It starts `pnpm run watch` and opens an Extension Development Host window with the extension loaded.

To run or debug individual tests, install the recommended **Extension Test Runner** extension (`ms-vscode.extension-test-runner`). It reads `.vscode-test.mjs` and lists the tests in the Testing view. From the command line:

```sh
pnpm exec vscode-test --grep "comment"                     # extension tests whose name matches
node --test --test-name-pattern="createTagSnippet" "scripts/**/*.test.mts"
```

## Tests

There are two kinds of tests.

**Unit tests (`scripts/*.test.mts`)** cover the cfdocs sync and the grammar. `cfdocs.test.mts` tests the sync. They build snippets from small, hand-written cfdocs entries, and update the tag names in a minimal grammar. They also run the command-line tool against a temporary fake cfdocs checkout and grammar file, so the real files are never touched. One test checks that the real `syntaxes/cfml.tmLanguage` still has exactly one tag-name rule the sync can update. They run in plain Node in well under a second.

`grammar.test.mts` tokenizes small CFML samples with the real grammar, using `vscode-textmate` and `vscode-oniguruma`, the engine VS Code uses. It then checks the scopes of individual tokens, with `token(lines, line, text)` and `hasScope(token, scope)` from `grammar-harness.mts`. The JavaScript and SQL grammars come from the built-in extensions of the VS Code copy that `@vscode/test-electron` keeps in `.vscode-test/`. The first run downloads it, and the tests fail with an error if `source.js` or `source.sql` is missing. To see a token's scopes while writing a test, run **Developer: Inspect Editor Tokens and Scopes** in VS Code. When you change the grammar, add a test that the text after the changed block is colored normally again.

**Extension tests (`src/test/*.test.ts`)** run inside a real VS Code instance, one file per unit:

- `ScriptContext.test.ts`: the `ScriptContext Tests` suite opens `resources/test/ScriptContext/*.cfc` and checks hard-coded line and column positions, so update those positions if you edit the fixtures. The other suite uses in-memory documents.
- `CfmlSnippetsDataSource.test.ts` and `CfmlSnippetsCompletionProvider.test.ts`: snippet loading and completion items, including the leading `<` handling from issue #32.
- `CommentCommands.test.ts`: runs the real `cfml.toggleComment` command on in-memory documents, with and without a selection.

`src/test/helpers.ts` creates in-memory CFML documents. In the text you pass to `openCfml` or `showCfml`, `|` marks the cursor, and two `|` marks the start and end of a selection.

Two details keep the comment-command tests reliable. Keep both if you change the test setup:

- `showCfml` waits until the document is the active editor and then runs `workbench.action.focusActiveEditorGroup`, because the built-in comment commands act on the focused editor.
- `.vscode-test.mjs` writes user settings for the throwaway test profile that disable Chat/AI features and the startup editor. Without them, the Chat input can take focus at startup. If the test window isn't the foreground app, VS Code then never notices focus moving back to the editor, and every comment command silently edits nothing. That happens often when tests run from a background terminal.

### Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on pushes to `master`. On Ubuntu, with the Node version from `.nvmrc` and the pnpm version from `packageManager`, it runs `pnpm install --frozen-lockfile`, `pnpm run check` and `pnpm test`. The VS Code tests run under `xvfb-run`, because VS Code needs a display. The workflow doesn't check out the cfdocs submodule: no test reads it.

## Syncing with cfdocs

Two things are generated from [cfdocs](https://github.com/foundeo/cfdocs) (`data/en/*.json`):

- **Snippets:** `resources/snippets/functions.json` and `resources/snippets/tags.json`.
- **Grammar tag names:** the list of CFML tag names in `syntaxes/cfml.tmLanguage`. It's a single rule, `(cfabort|cfadmin|…)[$\w]*` with scope `entity.name.tag.cfml`, which colors tag names used in script context. The rest of the grammar is maintained by hand.

The submodule pins the cfdocs commit the generated files come from. Syncing the submodule pointer and the generated files in the same commit keeps that link. To sync after cfdocs changes:

1. Move the submodule to the latest cfdocs `master`:

    ```sh
    git submodule update --init --remote vendor/cfdocs
    git -C vendor/cfdocs log -1 --format='%h %cd' --date=short    # note the commit for the message
    ```

2. Run the sync:

    ```sh
    pnpm run sync:cfdocs                               # reads vendor/cfdocs
    pnpm run sync:cfdocs --cfdocs /path/to/cfdocs      # another checkout
    ```

    It reports what it did, for example:

    ```
    Read 1106 functions and 170 tags from /path/to/vscode-coldfusion/vendor/cfdocs
    Wrote resources/snippets/functions.json (1106 snippets)
    Wrote resources/snippets/tags.json (166 snippets)
    Updated tag names in syntaxes/cfml.tmLanguage: 7 added (cfhtmlbody, cfstopwatch, …), 0 removed
    ```

    The snippet files are pretty-printed, with entries in cfdocs file-name order, so `git diff` shows exactly what changed upstream. The grammar is rewritten only when its tag list changed, and only that one line changes. If the grammar no longer contains exactly one such rule, the sync stops with an error rather than guessing.

3. Review the diff, run `pnpm test`, and try a few completions and some tag highlighting with **Launch Extension**.
4. Commit the submodule pointer together with the generated files, naming the cfdocs commit:

    ```sh
    git add vendor/cfdocs resources/snippets syntaxes/cfml.tmLanguage
    git commit -m "chore(snippets): sync with cfdocs <commit>"
    ```

Options, for `pnpm run sync:cfdocs` and the `snippets` / `grammar` shortcuts:

| Option | Default | Meaning |
| --- | --- | --- |
| `--cfdocs <dir>` | `vendor/cfdocs` | The cfdocs checkout to read. |
| `--only snippets\|grammar` | both | Sync only one target. `pnpm run snippets` and `pnpm run grammar` are shortcuts for this. |
| `--out <dir>` | `resources/snippets` | Where to write the snippet files. |
| `--grammar <file>` | `syntaxes/cfml.tmLanguage` | The grammar to update. |
| `--tags` | | Print the tag-name list and write nothing. |

How cfdocs entries become snippets (`scripts/cfdocs.mts`):

- **Functions:** required parameters become placeholders, `listLast(${1:list})`. A parameter with a list of known values becomes a choice, `${1|true,false|}`. Optional parameters appear only in the documentation.
- **Tags:** required attributes become placeholders, `<cfargument name="${1:name}">`. The tags in `CLOSED_TAGS` (such as `cfoutput` and `cfquery`) also insert their closing tag.
- **Excluded tags:** the tags in `EXCLUDED_TAGS` (`cfswitch`, `cfloop`, `cftry`, `cfset`) get no generated snippet. Hand-written multi-tag snippets for them live in `TAG_SNIPPETS` in `src/data/CfmlSnippetsDataSource.ts`.
- **Documentation:** each snippet's documentation is Markdown. It has the description, a usage line, and one line per parameter with its type, description, default value and allowed values.

## Packaging and publishing

```sh
pnpm run package          # builds coldfusion-<version>.vsix
code --install-extension coldfusion-<version>.vsix
```

`.vscodeignore` controls what goes into the package. Only the compiled extension (`out/` without tests and source maps), `resources/snippets/`, the grammar, the language configuration and the top-level docs ship. `vsce package` uses `--no-dependencies`, because vsce's dependency scan calls `npm list`, which doesn't understand pnpm's `node_modules` layout. The extension has no runtime dependencies.

To publish to the Marketplace:

1. Set `version` in `package.json`, and make sure `CHANGELOG.md` has a section for it. Replace `Unreleased` in its heading with the release date (`## v1.1.0 - YYYY-MM-DD`).
2. Run `pnpm exec vsce publish --no-dependencies`.

    `vsce` asks for a Personal Access Token and stores it in the system credential store (Keychain on macOS). Alternatively, set the `VSCE_PAT` environment variable or pass `--pat`.

## Security audit

`pnpm audit` should report no known vulnerabilities. Every dependency is a development tool, and the `.vsix` ships no `node_modules` at all. Advisories still matter for the machines and CI that run the tooling.

When the parents of a vulnerable package don't depend on a patched version yet, `pnpm-workspace.yaml` forces one with `overrides`. Each entry has a comment naming the advisory and the parent packages it comes through. The current entries cover `diff`, `serialize-javascript`, `glob` and `minimatch`, used by `@vscode/test-cli` (mocha, c8) and `@vscode/vsce`.

To handle a new advisory:

1. Run `pnpm audit` and `pnpm why <package>` to see which parent pulls in the vulnerable version.
2. Prefer upgrading the parent (`pnpm update --latest <parent>`) if a newer release depends on a patched version.
3. Otherwise add an override for the first patched major, with a comment, and run `pnpm install`. Start the range at the **first patched release** (for example `^14.0.2`), not the newest one. pnpm refuses versions published too recently (its minimum-release-age check), so a range that allows only a brand-new release fails to install. When that happens, pnpm may write a `minimumReleaseAgeExclude` entry into `pnpm-workspace.yaml`. Delete it rather than bypass the check, widen the range, and then run `pnpm clean --lockfile && pnpm install` so the lockfile picks an eligible version.
4. Check that the tooling still works. These code paths use the overridden packages:
    - `pnpm test`: mocha test discovery and results (`glob`, `minimatch`, `serialize-javascript`)
    - a deliberately failing assertion, to see mocha's "+ expected - actual" output (`diff`)
    - `pnpm exec vscode-test --coverage`: c8 (`glob`, `minimatch`)
    - `pnpm run package`: vsce file matching (`minimatch`)

Remove an override once the parents' own version ranges include a patched version. Check with `pnpm why <package>` after removing it, then run `pnpm audit` again.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), checked by [commitlint](https://commitlint.js.org/) with the `@commitlint/config-conventional` rules (`commitlint.config.mjs`). Commits made before this rule was introduced don't follow it. Leave them as they are.

```
<type>[optional scope][!]: <subject>

[optional body]

[optional footer(s)]
```

| Type | Use for |
| --- | --- |
| `feat` | A new user-visible feature (a snippet, command, setting, highlighting) |
| `fix` | A user-visible bug fix |
| `docs` | Documentation only (README, CONTRIBUTING, CHANGELOG, comments) |
| `test` | Adding or fixing tests |
| `refactor` | Code changes that neither fix a bug nor add a feature |
| `perf` | Performance improvements |
| `style` | Formatting only |
| `build` | Dependencies, the build, packaging (`package.json`, `pnpm-*.yaml`, `tsconfig.json`) |
| `ci` | CI configuration |
| `chore` | Other maintenance, such as regenerating snippets from cfdocs |
| `revert` | Reverting an earlier commit |

Scopes are optional. Useful ones in this repository are `snippets`, `grammar`, `comments`, `scripts`, `tests` and `deps`.

The rules that most often reject a message:

- **Type and subject:** the type is lowercase, and a colon and a space follow it (`fix: …`).
- **Subject case:** the subject doesn't start with a capital letter. Write `fix: drop double space`, not `fix: Drop double space`.
- **Full stop:** the subject doesn't end with a period.
- **Length:** the header is at most 100 characters, and so is each body line.
- **Breaking changes:** mark them with `!` after the type or scope (`feat!: …`), or with a `BREAKING CHANGE: …` footer.

Merge commits and `git revert` messages are accepted as git writes them.

Examples:

```
feat(snippets): add cfstopwatch snippet
fix(grammar): highlight cfhtmlbody in script context
build(deps): override glob to ^14.0.2 for GHSA-3g3m-2fjr-6pw4
chore(snippets): sync with cfdocs 809bd4a0
```

**How it's enforced:** `pnpm install` runs the `prepare` script, which sets `git config core.hooksPath .githooks`. The `.githooks/commit-msg` hook then rejects a non-conforming message before the commit is created. If you cloned before the hook existed, run `pnpm run prepare` once. To check commits that are already made, for example on a branch before opening a pull request, run:

```sh
pnpm exec commitlint --from master --to HEAD
```

Don't bypass the hook with `git commit --no-verify`.

### Branch names

Name branches `<type>/<short-description>`, using the same types as commit messages and a lowercase, hyphenated description. For example: `feat/cfstopwatch-snippet`, `fix/grammar-script-tags`, `build/modernize-toolchain`, `docs/contributing-guide`. Pick the type that fits most of the branch's commits.
