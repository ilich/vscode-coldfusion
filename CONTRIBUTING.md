# Contributing

This guide covers working on the extension: setup, building, testing, syncing the CFML snippets and grammar with the Lucee docs, the CFML parser, and packaging. The user-facing documentation is in [README.md](README.md), which is also the Visual Studio Marketplace page, so keep development notes here.

## Prerequisites

- **Node.js 24 or newer.** `.nvmrc` pins the major version (`nvm use`). The build scripts in `scripts/` run TypeScript directly with Node's built-in type stripping, so they need Node 24.
- **pnpm**, the version pinned in `package.json` (`packageManager`). With Corepack: `corepack enable`.
- **VS Code 1.146 or newer** to run the extension (`engines.vscode`).

## Setup

```sh
pnpm install
```

The [Lucee docs](https://docs.lucee.org/) are the source of the snippets and the grammar's tag names. You need them only to sync the snippets and grammar. To download them into `vendor/lucee-docs/` (git-ignored):

```sh
pnpm run download:lucee-docs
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
| `pnpm run compile` | Compiles `src/` into `out/`. The extension entry point is `out/cfmlMain.js`. It doesn't delete what it compiled before: the `.js` of a deleted or renamed source stays in `out/`. |
| `pnpm run clean` | Deletes `out/`. Packaging (`vscode:prepublish`) runs it before it compiles, so no stale file ships. |
| `pnpm run watch` | Incremental compile. The **Launch Extension** debug config starts it automatically. |
| `pnpm test` | Runs all tests: `test:unit`, `test:parser`, then `test:vscode`. |
| `pnpm run test:unit` | Unit tests for `scripts/` (`node --test`): the Lucee docs download and sync, the grammar, and the stability check of the Lucee goldens. Fast. The grammar tests use the VS Code copy in `.vscode-test/` and download it on the first run. |
| `pnpm run test:parser` | Compiles, then runs the CFML parser tests in `src/parser/test/` (`node --test` on `out/parser/test/`). Fast, no VS Code. |
| `pnpm run test:vscode` | Compiles, then runs the extension tests inside VS Code. The first run downloads VS Code into `.vscode-test/`. |
| `pnpm run lint` | oxlint over the whole repository. |
| `pnpm run format` | Formats files in place with oxfmt. |
| `pnpm run format:check` | Reports files that aren't formatted, without changing them. |
| `pnpm run typecheck:scripts` | Type-checks `scripts/`. |
| `pnpm run check` | Compile + scripts type-check + lint + format check. **Run it before committing.** |
| `pnpm run package` | Builds `coldfusion-<version>.vsix`. |
| `pnpm run download:lucee-docs` | Downloads the Lucee docs into `vendor/lucee-docs/` (see [Syncing with the Lucee docs](#syncing-with-the-lucee-docs)). |
| `pnpm run sync:lucee-docs` | Syncs the snippets, the grammar's tag names and the docs file (`resources/docs/lucee.json`) with the downloaded Lucee docs. |
| `pnpm run snippets` | Syncs only the snippet files. |
| `pnpm run grammar` | Syncs only the tag names in the grammar. |
| `pnpm run lucee:probe "<code>"` | Prints Lucee's parse tree of some code. Needs Java (see [Lucee parse trees](#lucee-parse-trees)). |
| `pnpm run conformance:goldens` | Records Lucee's parse trees of the conformance fixtures (the goldens). Needs Java. |
| `pnpm run bench:parser` | Compiles, then benchmarks the CFML parser against its performance targets (see [Parser benchmark and corpus](#parser-benchmark-and-corpus)). |
| `pnpm run corpus:parser` | Compiles, then parses every CFML file of a corpus of open-source projects in `vendor/corpus/`; `--fetch` clones them first. |

oxfmt doesn't format `resources/`, `syntaxes/` or Markdown files. Those are generated or third-party data, and reformatting them would only add noise to diffs.

## Project layout

```
src/
  cfmlMain.ts                 Extension entry point: registers commands, the completion provider, the hover provider and the docs command
  languages.ts                The language IDs: cfml (.cfm, .cfml, .cfc) and cfscript (.cfs)
  parser/                     The CFML parser: tag markup, CFScript and expressions in one syntax tree
                              (see "The parser"). It imports nothing from vscode or Node.
    test/                     Parser tests, run in plain Node (pnpm run test:parser)
  editor/ScriptContext.ts     Decides whether a position is in <cfscript>, <script>, <cfquery> or markup
  editor/commands/            The context-aware "CFML: Toggle Comment" command
  editor/providers/           Snippet completion provider
  data/                       Loads resources/snippets/*.json and adds hand-written multi-tag snippets
  docbox/                     DocBox support: declaration parsing, comment skeletons, completion,
                              the Add DocBox Documentation command, settings, running `box` and the
                              static web server that serves HTML documentation (DocsServer.ts)
  lucee/                      Lucee server commands: Install and Update read server.json, list the stable
                              Lucee versions from ForgeBox and run `box server set` (Update also
                              reinstalls commandbox-cfconfig first); Start and Stop run
                              `box server start --console` in a per-folder terminal (LuceeTerminals.ts)
  docs/                       Lucee documentation on hover and the Open Lucee Documentation command
    cfmlSymbols.ts            Scanner that finds the function, tag or attribute at an offset, and the functions a document defines
    docsFile.ts               Types of resources/docs/lucee.json (DocsFile, DocEntry, DocParam)
    LuceeDocs.ts              Loads the docs file and indexes functions, tags and member functions by name
    luceeVersion.ts           Reads the Lucee version from server.json and compares Lucee versions
    hoverMarkdown.ts          Builds the hover text, with the "Needs Lucee ..." warnings
    LuceeDocsHoverProvider.ts The hover provider: finds the docs for a position and caches the target version per folder
    openDocsCommand.ts        The Open Lucee Documentation command
  test/                       Extension tests (run inside VS Code)
scripts/
  download-lucee-docs.mts     Downloads and extracts the Lucee docs: pnpm run download:lucee-docs
  zip.mts                     Minimal zip reader used by the download
  lucee-tld.mts               Reads the tag syntax facts (body content, script form) from Lucee's core-base.tld
  lucee-docs.mts              Turns Lucee docs data into snippets, grammar tag names and the docs file (pure functions)
  sync-lucee-docs.mts         Command-line entry point: pnpm run sync:lucee-docs / snippets / grammar
  download-lucee-docs.test.mts  Unit tests for the download and the zip reader
  lucee-docs.test.mts         Unit tests for lucee-docs.mts and sync-lucee-docs.mts
  sync-lucee-docs.test.mts    Unit tests for the docs file target of the sync
  grammar-harness.mts         Tokenizes CFML with the real grammar, for the grammar tests
  grammar.test.mts            Grammar tests: checks the scopes of tokens in small CFML samples
  parser-bench.mts            Benchmarks the CFML parser against its performance targets
  parser-corpus.mts           Parses a corpus of open-source CFML (listed in parser-corpus.json)
  parser-runtime.mts          Loads the compiled parser (out/parser) for the two scripts above
  lucee-ast.mts               Records Lucee's own parse trees: pnpm run lucee:probe / conformance:goldens
  lucee-ast/AstDump.java      The one-off JVM program that lucee-ast.mts runs
resources/snippets/           Generated function and tag snippets shipped with the extension
resources/docs/lucee.json     Generated Lucee reference that hover and the docs command read
resources/test/               Test fixtures. resources/test/parser/ holds the parser's fixture files and
                              its conformance fixtures with their Lucee goldens.
docs/parser/                  How Lucee parses CFML (lucee-behaviour/) and where our parser differs (deviations.md)
syntaxes/cfml.tmLanguage      TextMate grammar (based on coldfusion.tmbundle). Any color theme works with it.
syntaxes/cfscript.tmLanguage.json  Grammar for .cfs script-only templates: reuses the CFScript rules of cfml.tmLanguage
syntaxes/docbox.tmLanguage.json  Injection grammar for DocBox tags inside /** */ comments
cfml.configuration.json       Brackets, auto-closing pairs and default comment tokens
vendor/lucee-docs/            Downloaded Lucee docs (git-ignored): the source of the snippets and grammar tag names
vendor/lucee/                 The Lucee jar that records the goldens, downloaded by lucee-ast.mts (git-ignored)
vendor/corpus/                The parser corpus, fetched by `pnpm run corpus:parser --fetch` (git-ignored)
.github/workflows/ci.yml      CI: lint and tests on every pull request
```

The grammar doesn't carry its own JavaScript or SQL grammar. `<script>` blocks include VS Code's built-in `source.js`, and `<cfquery>` bodies and SQL strings in CFScript include `source.sql`. CFML still works inside them through the `injections` dictionary at the top of `syntaxes/cfml.tmLanguage`:

- **`<script>`:** CFML tags are injected into every block, and `#expressions#` only into blocks inside `<cfoutput>` (scope `meta.embedded.block.js.cfml.cfoutput`), so `$("#id")` stays plain JavaScript elsewhere.
- **SQL:** each region's own patterns color CFML tags and `#expressions#`. The injections replace the SQL string rules with ones that allow `#expressions#`. A CFScript string only gets the rule for the other quote character.
- **`.cfs` files:** a grammar's `injections` only apply when it is the root grammar, so `syntaxes/cfscript.tmLanguage.json` repeats the two injections for SQL strings inside CFScript strings. Their rules live in the repository of `cfml.tmLanguage` (`source-cfml-script-sql-single-quoted-string` and `source-cfml-script-sql-double-quoted-string`), and both grammars include them. If you add an injection that CFScript needs, add it to both grammars.
- **Selectors:** injections use left priority (`L:`), so they beat the embedded grammar, and the end pattern of the enclosing rule too. That's why every selector excludes CFML tags, strings, comments and `#…#` expressions, and why no injection matches `</cfquery>` or a closing quote. Otherwise blocks run away. The grammar tests check that each block ends.

### How the comment command works

`cfml.toggleComment` (`Ctrl/Cmd+/`) replaces the default Toggle Line Comment for CFML files. Without a selection it toggles a line comment on the current line. With a selection it toggles a block comment around exactly the selected text.

1. The command uses `ScriptContext` to find out whether the cursor is in script (`<cfscript>`, `<script>`, or a CFC with no tags at all), in a query (`<cfquery>`), or in tag markup. `ScriptContext` is a regular-expression heuristic: it compares the last opening tag with the last closing tag before the cursor.
2. It sets the comment tokens for the `cfml` language on the fly with `vscode.languages.setLanguageConfiguration`: `//` and `/* */` for script, `--` and `/* */` for queries, `<!--- --->` for markup.
3. It then runs VS Code's built-in `editor.action.commentLine` (no selection) or `editor.action.blockComment` (selection). For a line comment in markup it sets only the `<!--- --->` block comment, with no line comment. VS Code's Toggle Line Comment then wraps the line in a block comment and removes it again, as it does for HTML.

The built-in commands act on the editor that has **keyboard focus**, while `ScriptContext` reads `window.activeTextEditor`. These are the same editor when you use the keyboard shortcut. They can differ if focus is elsewhere, for example in the Chat input.

### How hover finds the symbol

`resolveSymbol` in `src/docs/cfmlSymbols.ts` scans the document text from the start until it reaches the word at the position, and returns the function, member function, tag or attribute under it. It's a small state machine, not a parser:

1. The scanner is in one of four states: tag markup, a CF tag (between `<cf…` and `>`), CFScript (`<cfscript>` and the whole text of script-only documents; a plain `<script>` block is markup, so JavaScript is not read as CFScript), or a CFML comment (`<!--- --->`). CFML comments nest, and everything inside one is skipped.
2. A function hover fires in CFScript, in the expressions of `cfset`, `cfif`, `cfelseif` and `cfreturn`, and in `#…#` inside `cfoutput` and `cfquery` bodies, attribute values and strings. In markup, a `#` counts only if its closing `#` is on the same line before the next `<`. That way `color: #fff;` in CSS or an unpaired `#` in text doesn't start an expression.
3. Tags also work in script form: `query name="q" { }`, `throw "msg";` and `http url="x";` resolve to `cfquery`, `cfthrow` and `cfhttp`, and their attributes resolve like tag attributes. Script keywords (`if`, `return`, `var` and so on) never resolve as tags.
4. `findDocs` in `LuceeDocsHoverProvider.ts` then looks the symbol up in the docs and drops it when the name is unknown to the docs, or when the document defines a function with that name (`definedFunctions`), because the document's own function wins over a built-in. Member functions match by name only, since the type of the variable is unknown, so the hover lists every built-in with that member name.
5. A document is script-only when its language is `cfscript` (a `.cfs` file), or when it is a `.cfc` with no `<cf`. Every other CFML document, such as a `.cfm` page, is markup, so HTML and JavaScript are not read as CFScript.

## Running and debugging

Open the folder in VS Code and press **F5** (**Launch Extension**). It starts `pnpm run watch` and opens an Extension Development Host window with the extension loaded.

To run or debug individual tests, install the recommended **Extension Test Runner** extension (`ms-vscode.extension-test-runner`). It reads `.vscode-test.mjs` and lists the tests in the Testing view. From the command line:

```sh
pnpm exec vscode-test --grep "comment"                     # extension tests whose name matches
node --test --test-name-pattern="createTagSnippet" "scripts/**/*.test.mts"
```

## Tests

There are three kinds of tests.

**Unit tests (`scripts/*.test.mts`)** cover the Lucee docs download and sync, and the grammar. `lucee-docs.test.mts` tests the sync. It builds snippets from small, hand-written Lucee docs entries, and updates the tag names in a minimal grammar. It also runs the command-line tool against a temporary fake docs directory and grammar file, so the real files are never touched. One test checks that the real `syntaxes/cfml.tmLanguage` still has exactly one tag-name rule the sync can update. `download-lucee-docs.test.mts` tests the zip reader and the extraction with zip archives built in memory, and the `--zip` option with a local archive; it never downloads anything. `lucee-ast.test.mts` tests how the goldens' stability check compares two runs; it doesn't run Java. They run in plain Node in about a second.

`grammar.test.mts` tokenizes small CFML samples with the real grammar, using `vscode-textmate` and `vscode-oniguruma`, the engine VS Code uses. It then checks the scopes of individual tokens, with `token(lines, line, text)` and `hasScope(token, scope)` from `grammar-harness.mts`. The JavaScript and SQL grammars come from the built-in extensions of the VS Code copy that `@vscode/test-electron` keeps in `.vscode-test/`. The first run downloads it, and the tests fail with an error if `source.js` or `source.sql` is missing. To see a token's scopes while writing a test, run **Developer: Inspect Editor Tokens and Scopes** in VS Code. When you change the grammar, add a test that the text after the changed block is colored normally again. The harness also loads `syntaxes/docbox.tmLanguage.json` as an injection into `text.html.cfm` and `source.cfscript`, the way `injectTo` in `package.json` does in VS Code, so the DocBox tests see the tags inside `/** */` comments. `tokenize` reads the sample as a `.cfm`/`.cfc` file, and `tokenizeCfs` as a `.cfs` file.

**Parser tests (`src/parser/test/*.test.ts`)** run in plain Node (`pnpm run test:parser`), in well under a minute. `core`, `expressions`, `statements` and `template` test one part of the parser each. `integration.test.ts` tests the parts inside each other and parses the fixture files in `resources/test/parser/files/`: realistic `.cfm`, `.cfc` and `.cfs` files written for this project (don't copy files from other projects). Each must parse with no errors with the real tag table, and Lucee must accept it too: check a new or changed fixture with `pnpm run lucee:probe "$(cat <file>)"` (add `--mode script` for a script `.cfc` or a `.cfs`). `conformance.test.ts` compares the tree with Lucee's own parse trees (see "Conformance fixtures" below). `recovery.test.ts` cuts and damages the fixtures, nests 10,000 levels deep and parses random garbage. Its random inputs come from a seeded generator, with the seed in the test name, so a failure can be reproduced; never use `Math.random` there. `incremental.test.ts` applies random edits to the fixtures (seeded the same way) and checks after each that `reparse()` gives exactly the tree, tokens and errors of a full parse, and that typing inside a function of a large file re-parses only that function (through `setReparseHookForTesting`). Every test checks the tree with `checkInvariants` from `helpers.ts`, which also fails when the parser threw and `parse()` fell back to its safety net.

**Extension tests (`src/test/*.test.ts`)** run inside a real VS Code instance, one file per unit:

- `ScriptContext.test.ts`: the `ScriptContext Tests` suite opens `resources/test/ScriptContext/*.cfc` and checks hard-coded line and column positions, so update those positions if you edit the fixtures. The other suite uses in-memory documents.
- `CfmlSnippetsDataSource.test.ts` and `CfmlSnippetsCompletionProvider.test.ts`: snippet loading and completion items, including the leading `<` handling from issue #32, word-based suggestions, and the marking and sort order of snippets newer than the project's Lucee version.
- `CfmlSymbols.test.ts`: the scanner, with a `|` cursor in samples of markup, tags, CFScript, script-form tags, comments, `#…#` expressions and unfinished text.
- `LuceeDocs.test.ts`: loading `resources/docs/lucee.json` and the lookups by function, tag and member name.
- `LuceeVersion.test.ts`: parsing and comparing Lucee versions and reading the version from `server.json`.
- `LuceeDocsHover.test.ts`: the hover text, the version warnings, the dropped names, and which documents count as script.
- `OpenDocsCommand.test.ts`: the Open Lucee Documentation command, with a fake UI for the quick pick and the browser.
- `Languages.test.ts`: the language VS Code picks for each file extension Lucee runs.
- `CommentCommands.test.ts`: runs the real `cfml.toggleComment` command on in-memory documents, with and without a selection.

- `DocBox*.test.ts`: declaration parsing, comment skeletons, completion, the Add DocBox Documentation command, settings, running `box`, the documentation web server and the install, generate and open commands. `DocBoxDocsServer.test.ts` starts real servers on `127.0.0.1` and checks that requests can't leave the documentation folder (`..`, encoded separators, symbolic links), that other methods and Host headers are refused, and how ports are chosen. The `box` tests use `src/test/fakeBox.ts`, a small Node script written to a temporary folder that records its arguments and answers from a JSON file, so they never need CommandBox. It relies on a shebang, so those suites are skipped on Windows.
- `Lucee*.test.ts`: reading `server.json`, comparing Lucee versions and the Install, Update, Start and Stop Lucee Server commands. The command tests use `fakeBox.ts` too, pass a fake in place of the ForgeBox lookup, so they don't touch the network, and a fake terminal host that records the text sent to the terminal, with and without shell integration. `src/test/fakeUi.ts` records the messages both the DocBox and the Lucee commands show and answers their prompts.

`src/test/helpers.ts` creates in-memory CFML documents, or `.cfs` ones with the `cfscript` language as the second argument. In the text you pass to `openCfml` or `showCfml`, `|` marks the cursor, and two `|` marks the start and end of a selection.

Two details keep the comment-command tests reliable. Keep both if you change the test setup:

- `showCfml` waits until the document is the active editor and then runs `workbench.action.focusActiveEditorGroup`, because the built-in comment commands act on the focused editor.
- `.vscode-test.mjs` writes user settings for the throwaway test profile that disable Chat/AI features and the startup editor. Without them, the Chat input can take focus at startup. If the test window isn't the foreground app, VS Code then never notices focus moving back to the editor, and every comment command silently edits nothing. That happens often when tests run from a background terminal.

### Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`. On Ubuntu, with the Node version from `.nvmrc` and the pnpm version from `packageManager`, it runs `pnpm install --frozen-lockfile`, `pnpm run check` and `pnpm test`. The VS Code tests run under `xvfb-run`, because VS Code needs a display. The workflow doesn't download the Lucee docs: no test reads them or touches the network. It doesn't install Java either: the parser's conformance test reads the committed goldens.

## Syncing with the Lucee docs

Three things are generated from the Lucee docs' tag and function reference, which Lucee publishes in the cfdocs JSON format as [lucee-docs-json.zip](https://docs.lucee.org/lucee-docs-json.zip) (one `<name>.json` file per tag or function):

- **Snippets:** `resources/snippets/functions.json` and `resources/snippets/tags.json`.
- **Grammar tag names:** the list of CFML tag names in `syntaxes/cfml.tmLanguage`. It's a single rule, `(cfabort|cfajaximport|…)[$\w]*` with scope `entity.name.tag.cfml`, which colors tag names used in script context. The rest of the grammar is maintained by hand.
- **Docs file:** `resources/docs/lucee.json`, the structured reference (syntax, description, parameters, return type, member function, minimum Lucee version, deprecation and link) that hover and the docs command read. Its shape is `DocsFile` in `src/docs/docsFile.ts`. Entries without a docs.lucee.org link are skipped. The export has no deprecation field, so `deprecation()` in `scripts/lucee-docs.mts` takes the sentence that says so from the description (`deprecated`, plus `deprecatedSince` when it names a version). A notice paragraph at the start of a description is kept whole, because its advice often comes a few sentences later. It skips mentions of another, deprecated name and deprecated values of an attribute. When a docs update phrases a deprecation differently, add the phrasing and a test there.

The docs aren't committed. To sync after the Lucee docs change:

1. Download the latest docs:

    ```sh
    pnpm run download:lucee-docs
    ```

    It downloads the archive, checks it against the SHA-1 that Lucee publishes next to it ([lucee-docs-json.sha1](https://docs.lucee.org/lucee-docs-json.sha1)), and replaces `vendor/lucee-docs/` with its JSON files. It also downloads Lucee's `core-base.tld` (the core tag library, pinned to a commit in `LUCEE_TLD_URL`) into the same folder, and writes `vendor/lucee-docs/.source.json` with the URL, SHA-1 and `Last-Modified` date of the archive and the URL and SHA-1 of the TLD, which the sync reports. The TLD is data: the sync reads it with `scripts/lucee-tld.mts` and stores per-tag syntax facts for the parser (`tagSyntax`: body content, script form, expression attribute) on the matching tags in the docs file. Tags the TLD doesn't define (extension tags such as `cfmail`) have none. Core tags the TLD marks hidden (`cfadmin`, `cfluceeai` and a few more) aren't in the docs, so the sync doesn't see them; the parser's tag table adds them from `HIDDEN_CORE_TAGS` in `src/parser/tagData.ts`, whose facts come from the same TLD. `--dir <dir>` extracts somewhere else, `--zip <file>` extracts an archive you already have instead of downloading (and then skips the TLD unless you pass `--tld <file>` too). Without the TLD the sync stops before it writes anything when the docs file is one of its targets, because a docs file without `tagSyntax` makes the parser flag valid code (`<cfif x GT 1>`); pass `--no-tld` to the sync to write it anyway.

2. Run the sync:

    ```sh
    pnpm run sync:lucee-docs                           # reads vendor/lucee-docs
    pnpm run sync:lucee-docs --docs /path/to/docs      # another directory of extracted docs
    ```

    It reports what it did, for example:

    ```
    Read 840 functions and 123 tags from vendor/lucee-docs (lucee-docs-json.zip of Tue, 08 Dec 2026 09:36:46 GMT, SHA-1 fab5c15a)
    Wrote resources/snippets/functions.json (840 snippets)
    Wrote resources/snippets/tags.json (119 snippets)
    syntaxes/cfml.tmLanguage tag names are up to date
    Wrote resources/docs/lucee.json (840 functions, 123 tags)
    ```

    The snippet files are pretty-printed, with entries in file-name order, so `git diff` shows exactly what changed upstream. The grammar is rewritten only when its tag list changed, and only that one line changes. If the grammar no longer contains exactly one such rule, the sync stops with an error rather than guessing.

3. Review the diff, run `pnpm test`, and try a few completions and some tag highlighting with **Launch Extension**.
4. Commit the generated files, naming the date and SHA-1 of the docs from the sync output:

    ```sh
    git add resources/snippets resources/docs syntaxes/cfml.tmLanguage
    git commit -m "chore(snippets): sync with lucee docs of 2026-12-08 (fab5c15a)"
    ```

Options, for `pnpm run sync:lucee-docs` and the `snippets` / `grammar` shortcuts:

| Option | Default | Meaning |
| --- | --- | --- |
| `--docs <dir>` | `vendor/lucee-docs` | The directory of extracted Lucee docs to read. |
| `--only snippets\|grammar\|docs` | all three | Sync only one target. `pnpm run snippets` and `pnpm run grammar` are shortcuts for this. |
| `--out <dir>` | `resources/snippets` | Where to write the snippet files. |
| `--grammar <file>` | `syntaxes/cfml.tmLanguage` | The grammar to update. |
| `--docs-out <file>` | `resources/docs/lucee.json` | Where to write the docs file. |
| `--tags` | | Print the tag-name list and write nothing. |

How Lucee docs entries become snippets (`scripts/lucee-docs.mts`):

- **Functions:** required parameters become placeholders, `listLast(${1:list})`. Optional parameters appear only in the documentation.
- **Function names:** the export mixes `listLast`, `QueryExecute` and `hTMLEditFormat`. `functionName()` turns them into camelCase by lowering the leading word or acronym, except for the capital that starts the next word: `queryExecute`, `ormFlush`, `htmlEditFormat`. Capitals later in the name are kept as Lucee writes them. Names the rule splits wrongly, such as `acos` and `lsLCase`, are in `FUNCTION_NAME_OVERRIDES`.
- **Tags:** required attributes become placeholders, `<cfargument name="${1:name}">`. Tags whose body Lucee marks as required (`"body": "required"`, such as `cfoutput` and `cflock`) also insert their closing tag, and so do the tags in `CLOSED_TAGS` (`cfquery`), whose body is optional but almost always there.
- **Excluded tags:** the tags in `EXCLUDED_TAGS` (`cfswitch`, `cfloop`, `cftry`, `cfset`) get no generated snippet. Hand-written multi-tag snippets for them live in `TAG_SNIPPETS` in `src/data/CfmlSnippetsDataSource.ts`.
- **Documentation:** each snippet's documentation is Markdown. It has the description, a link to the page on docs.lucee.org, a usage line, and one line per parameter with its type, description, default value and aliases. Lucee writes `"default": false` (a boolean) for every tag attribute that has no default, so a boolean `false` is treated as "no default". A string `"false"` is a real default.
- **Coverage:** the export has only what Lucee supports. Tags and functions that exist only in Adobe ColdFusion (such as `cfgrid` or `spreadsheetNew()`) have no snippets and no entry in the grammar's tag-name list.

## The parser

`src/parser/` is an editor-first CFML parser. It reads tag templates, script components and `.cfs` files into one syntax tree with exact source positions, and the language server will build on it. It is written for the editor, not for running code:

- **It never throws and never stops.** Any text, however broken, gives a tree, tokens and a list of syntax errors. A missing piece is a `Missing` node, skipped text is an `ErrorNode`, and each recovery reports one error. Should a sub-parser throw anyway (a bug), `parse()` returns a fallback result with `crashed` set, and the tests fail.
- **It never flags code Lucee runs.** When it is unsure whether something is an error, it reports nothing. Unknown tags, such as custom and extension tags, are never errors.
- **It is lossless.** Every character of the text belongs to exactly one token, comments and whitespace included, so joining the tokens gives back the text.
- **Offsets are UTF-16 code units** (JavaScript string indices), and every range is `[start, end)`. `LineIndex` converts offsets to LSP lines and characters; `\r\n`, `\n` and `\r` are each one line break.
- **It follows Lucee 7.** It accepts the newest Lucee syntax in every file and has no version option.
- **It runs outside VS Code.** Nothing in `src/parser/` imports `vscode` or a Node built-in; the only import from outside the folder is `import type` from `src/docs/docsFile.ts`. A test in `core.test.ts` checks every `src/parser/*.ts` file: it fails on any `import` or `export … from` (side-effect imports and both quote styles included) of anything but the folder's own `./` modules and `import type` from the docs file, and on any `import(…)` or `require(…)`.

### The clean-room rule

Lucee is licensed under the LGPL 2.1 and this extension under MIT. Build the parser from the behaviour documents in [`docs/parser/lucee-behaviour/`](docs/parser/lucee-behaviour/README.md), from Lucee's documented and observed behaviour (`pnpm run lucee:probe`), from the goldens and from the tests. Never read or translate Lucee's Java source while working on the parser, and never copy code or tests from Lucee or from other projects into the fixtures. When a behaviour document is wrong or incomplete, fix the document first, from what Lucee does, then the parser.

### Layout

| File | What it does |
| --- | --- |
| `index.ts` | The public API, all that editor code may import: `parse(text, kind, options)`, `reparse(previous, changes, options)`, `sourceKindFor(fileName, text)`, `firstErrorPerLine()`, the node, error and token types (with `isTrivia()`), `walk()` and `children()`, `LineIndex`, and `tagTableFromDocs()` with its types. A test in `core.test.ts` pins the list. |
| `internal.ts` | The internals, for the parser's own tests: `ParserContext`, the sub-parsers (`parseExpression`, `parseScript`, `parseTemplate` …), the incremental bookkeeping, `MAX_DEPTH`, `HIDDEN_CORE_TAGS` and the test hooks (`setParseHookForTesting`, `setReparseHookForTesting`, `setSpliceFaultForTesting`, `setPrescanBudgetForTesting`). Nothing outside `src/parser/` imports it. |
| `ast.ts` | The node types. |
| `tokens.ts` | The token kinds. Trivia (whitespace, line breaks, comments) are tokens too. |
| `errors.ts` | The error codes: `expected`, `unexpected`, `unclosed`, `mismatchedEndTag`, `strayEndTag` and `tooDeep`. |
| `context.ts` | `ParserContext`, the cursor the sub-parsers share: it reads the text, records tokens and errors, and tracks nesting depth, context flags and `cfimport` prefixes. |
| `template.ts` | Templates: text, tags and `#…#` output ([01-tags.md](docs/parser/lucee-behaviour/01-tags.md)). Open tags are an explicit stack, so deep nesting can't overflow the call stack. |
| `statements.ts` | Script statements and declarations: components, functions, properties, `static`, imports and tags in script ([02-script-statements.md](docs/parser/lucee-behaviour/02-script-statements.md)). |
| `expressions.ts` | Expressions, by precedence climbing over Lucee's levels ([03-expressions.md](docs/parser/lucee-behaviour/03-expressions.md)). |
| `incremental.ts` | Incremental re-parsing: after an edit, only the smallest `{ … }` block or closed tag around it is parsed again, and only when that gives exactly the result of a full parse. Otherwise the whole file is parsed. |
| `tagData.ts` | The tag table: `tagTableFromDocs()` builds it from `resources/docs/lucee.json` (the `tagSyntax` facts of the Lucee docs sync), plus `HIDDEN_CORE_TAGS`, the core tags the docs don't list. |
| `lineIndex.ts` | `LineIndex`: offsets to lines and characters and back. |
| `walk.ts` | `walk()` and `children()`: the children of a node in source order. |

`sourceKindFor()` decides how a file is read, as Lucee does: a `.cfs` file is `script`; a `.cfc` is a `component` (script) when it has no `<cf` or `</cf`, or when it starts, after whitespace and comments, with `component`, `interface`, `abstract`, `final` or `import`; everything else is a `template`.

### The syntax tree

Every node has a `kind` and a range (`start`, `end`). Its children are fields, in source order, and lie inside its range. The root is a `TemplateFile` (a template, or a `.cfc` written with tags) or a `ScriptFile` (a script component or a `.cfs` file). The main groups, all in `ast.ts`:

- **Templates:** `Text`, `Comment` (`<!--- --->`), `Output` (`#…#` in text), `Tag` (with its `Attribute`s, an `expression` for tags such as `cfset` and `cfif`, a `body` of template nodes or the `script` of a `cfscript`, and its `EndTag`), and `UnquotedValue`.
- **Statements:** `Block`, `ExpressionStatement`, `VarStatement`, `If`, the loops, `Switch`, `Try` and `Catch`, `Return`, `Break` and `Continue`, `Import`, `FunctionDeclaration` with its `Parameter`s, `ComponentDeclaration` (components, interfaces, inline components), `StaticBlock`, `ScriptTag` (a tag written in script, such as `lock name="x" { }` or `cflock(name="x")`), `TagIsland` (template code between three backticks) and `EmptyStatement`. Doc comments are `DocComment` nodes on the declaration they document, and type names `TypeName`s.
- **Expressions:** literals, `StringLiteral` with its `StringText` and `Interpolation` parts, `ArrayLiteral` and `StructLiteral`, `Identifier`, `Member`, `Index`, `Call`, `StaticAccess`, `New`, `Unary`, `Update`, `Binary`, `Assignment`, `VarExpression`, `Conditional`, `FunctionExpression` (closures), `ArrowFunction` and `Paren`.
- **Recovery:** `Missing` (with what was expected there) and `ErrorNode`.

The tree's height isn't bounded. The depth limit (`MAX_DEPTH`) stops deep nesting of brackets, blocks and tags, but a chain of a left-associative operator (`a & b & c & …`) or of `else if` is as tall as it is long, thousands of nodes for generated code. Code that reads the tree must traverse it with `walk()`, which uses no recursion, and never with a recursive function of its own, which can overflow the call stack.

Tag names and keywords are lower case in the tree, whatever their case in the source (`<CFOUTPUT>`, `FUNCTION`). Identifiers keep their spelling. Operator names are those of Lucee's AST (`04-ast-format.md` §4.4). Where the tree differs from Lucee's on purpose, [`docs/parser/deviations.md`](docs/parser/deviations.md) says so.

`reparse()` consumes its `previous` result: the new result shares its tree, tokens and errors, and updates their offsets in place. Its JSDoc in `index.ts` gives the rules for changes, ownership and when it falls back to a full parse.

### Adding or changing syntax

1. Read what Lucee does in the behaviour document for the area. If the document doesn't say, or you doubt it, probe Lucee with `pnpm run lucee:probe "<code>"` (`--mode script` for script) and fix the document first.
2. Add or change the node type in `ast.ts`, and add it to the `Statement` or `Expression` union. If its fields aren't declared in source order, list them in `SOURCE_ORDER` in `walk.ts`. Every number in a node must be an offset: incremental re-parsing shifts every number field of the nodes after an edit.
3. Parse it in `template.ts`, `statements.ts` or `expressions.ts`. A rule that doesn't match must leave the cursor where it was. Recover with one error, at a synchronisation point (`;`, `}` or a line that starts a statement), and never report code Lucee runs. A look-ahead that reads far past the construct, or back before it, must be recorded in `ctx.scans` or end in an `unclosed` error, or incremental re-parsing can give a different tree from a full parse.
4. Map the node to Lucee's shape in `toLuceeShape()` in `src/parser/test/luceeShape.ts`.
5. Add tests: unit tests in the test file of the part you changed, and a conformance fixture with its golden (see [Conformance fixtures](#conformance-fixtures)). Code Lucee accepts must parse without errors.
6. If the parser now does something other than Lucee on purpose, list it in `docs/parser/deviations.md`, and in `known-differences.json` when the conformance test sees it.
7. Run `pnpm run test:parser`, and `pnpm run bench:parser` when the change could affect speed. Before a pull request that changes the parser, run `pnpm run corpus:parser` too.

The parser tests are described under [Tests](#tests).

### Lucee parse trees

The CFML parser in `src/parser` is checked against Lucee's own parse trees, and `docs/parser/lucee-behaviour/` describes what Lucee does. `scripts/lucee-ast.mts` records those trees. It runs Lucee's `astFromString()` in a one-off JVM (`scripts/lucee-ast/AstDump.java`). It never touches CommandBox, starts no server and opens no port. Only developers run it, and the tests never need it.

It needs a JDK (`java` and `javac`, Java 17 or newer). The first run downloads about 25 MB into `vendor/lucee/` (git-ignored): the Lucee 7.1.2.195 light jar, checked against a fixed SHA-256, and three Jakarta API jars, checked against their Maven Central SHA-1 (fixed in the script, so nothing is fetched when the jars are present). It compiles `AstDump.java` into `vendor/lucee/classes/`, and Lucee deploys its server folder into `vendor/lucee/base`, which takes a minute or two the first time. Later runs take a second or two. `AstDump.class` is compiled again whenever the SHA-256 of `AstDump.java` changes (the hash is kept in `vendor/lucee/classes/AstDump.java.sha256`), so a `vendor/` copied from another checkout can't run an old version of it.

```sh
pnpm run lucee:probe "x = 1 + 2;" --mode script   # print the AST JSON of some code (--mode tag is the default, --pretty indents)
pnpm run conformance:goldens                         # record resources/test/parser/conformance/**/*.lucee.json
node scripts/lucee-ast.mts --goldens <dir>           # the same for another directory
```

`--goldens` records every file twice, in two JVMs, the second time in reverse order, and writes nothing when a file's tree differs between the two runs. Each file also gets a new script engine, so nothing one file declares, such as an `import`, can change how the next one is read. It then writes `<file>.lucee.json` next to every `*.cfm`, `*.cfc` and `*.cfs` under the directory, as `{"ast": …}` or `{"error": "…"}` when Lucee rejects the file, and a `LUCEE_VERSION` file. Files are read as UTF-8. A `.cfs` file is parsed in script mode. A `.cfc` file is parsed in script mode when it has no `<cf` or `</cf` anywhere, or when it starts, after whitespace and comments, with `component`, `interface`, `abstract`, `final` or `import` (the rule of `sourceKindFor` in `src/parser/index.ts`), and in tag mode otherwise. Everything else is parsed in tag mode.

#### Conformance fixtures

`src/parser/test/conformance.test.ts` parses every fixture in `resources/test/parser/conformance/` with the real tag table and compares the tree with the fixture's golden. `src/parser/test/luceeShape.ts` holds the adapter and the comparison: `toLuceeShape()` writes our tree in Lucee's vocabulary (`docs/parser/lucee-behaviour/04-ast-format.md` §4), `normalise()` reduces both trees to what both parsers decide (§8.4: names upper case, casts unwrapped, whitespace-only template text dropped, derived keys such as `raw` and `isBuiltIn` left out), and `differences()` lists where they differ. Each fixture is compared twice, without positions and with the offsets of the node types whose Lucee positions are exact (§8.5). A fixture whose golden is an `error` only checks that the parser reports at least one error; every other fixture must parse without errors.

To add a fixture:

1. Write a small `.cfm`, `.cfc` or `.cfs` file in `resources/test/parser/conformance/` (one topic per file, our own code, never copied from Lucee's tests). Name a fixture of invalid code `error-….cfs` (or `.cfm`).
2. Run `pnpm run conformance:goldens`. It rewrites every golden and `LUCEE_VERSION`, which must stay `7.1.2.195`. Commit the goldens, and never edit them by hand.
3. Run `pnpm run test:parser`. For each difference, decide what is right:
    - a wrong rule in a behaviour document: fix the document first, from Lucee's observed behaviour (`pnpm run lucee:probe`), then the parser;
    - a parser bug: fix the parser;
    - a difference in shape only (Lucee's vocabulary, a rewrite Lucee does, a position quirk): map it in `luceeShape.ts`;
    - a difference on purpose: add `{ "file", "path", "reason" }` to `known-differences.json`, where `path` is the location in the normalised tree as the failure prints it (everything under it is skipped), and list it in `docs/parser/deviations.md`.

The test reads only the committed goldens, so it needs neither Java nor the network.

### Parser benchmark and corpus

Two developer scripts check the parser on more than the tests do. Neither runs in `pnpm test` or CI.

**Benchmark.** `pnpm run bench:parser` (`scripts/parser-bench.mts`) generates its inputs from the parser fixtures and from code, so it needs no network: a template, a script component and a tag component of 2,000 and of 20,000 lines, a minified script component on one 1 MB line, a script component with 5,000 tag islands, a script of tag islands and strings on one 1 MB line, a template with 10,000 distinct custom tags, and keystroke sessions that type a statement one character at a time and delete it again, calling `reparse()` after each keystroke, near the top, in the middle and near the end of a 20,000-line script component and template. It prints the median and 95th percentile of each case against the design's targets: under 20 ms for a 2,000-line file, under 200 ms for a 20,000-line file (and for the two 1 MB lines and the two stress files, which are as large), under 5 ms for a keystroke. It exits with 1 when a gated median misses its target. `--runs <n>` sets the runs a case (default 30, twice that for the 2,000-line files).

The keystroke cases are printed but **not gated** by default: their rows say "not gated" when they miss the target, and they don't change the exit code. `pnpm run bench:parser --gate-incremental` (or `PARSER_BENCH_GATE_INCREMENTAL=1 pnpm run bench:parser`) gates them. For each file the benchmark adds a `worst` row, the position whose median is slowest, and only that row is gated: it must be under 5 ms. The worst position is usually near the top of the file, because an incremental re-parse shifts the offsets of everything after the edit. To check keystroke speed, run the gated benchmark and read the `worst` rows; the other keystroke rows show how the cost depends on where the edit is. Profile a slow case with `node --cpu-prof scripts/parser-bench.mts` after `pnpm run compile`.

**Corpus.** `scripts/parser-corpus.json` lists about 20 public CFML repositories (Lucee's own `test/` folder, ColdBox, TestBox, CommandBox, FW/1, Wheels, ContentBox, Preside, Masa CMS and others), each pinned to a commit, with its licence. `pnpm run corpus:parser --fetch` clones each one shallowly (blob-less, sparse when the entry lists `paths`) into the git-ignored `vendor/corpus/<name>`, at its pinned commit; without `--fetch` the script parses what is there. The fetched code is only read, never run, never committed, and never used by the tests. The script parses every `.cfm`, `.cfml`, `.cfc` and `.cfs` with the real tag table and `sourceKindFor()`, checks the test invariants on each (`checkInvariants`), and prints the files per repository, the exceptions and invariant failures (both must be 0; the exit code is 1 otherwise), the files with errors, the 20 most common errors with example locations (`--examples <n>`) and the slowest files. `--only <name>` limits it to one repository, and `--grep <text>` prints every error whose message contains the text.

Files with errors are expected: real code has Adobe-only syntax, templates for code generators and broken files, and Lucee's tests include code that must fail. For an error on code that Lucee compiles (check with `pnpm run lucee:probe`), write a small fixture of your own that shows it, never a copy of the corpus file, in `resources/test/parser/conformance/` or in the parser tests, and then fix the parser. To add a repository, confirm its name and licence with `gh repo view owner/name --json nameWithOwner,licenseInfo,defaultBranchRef` and pin the commit.

## Packaging and publishing

```sh
pnpm run package          # builds coldfusion-<version>.vsix
code --install-extension coldfusion-<version>.vsix
```

`vsce` runs `vscode:prepublish` first, which deletes `out/` and compiles it again, so the package holds only what the current sources compile to. `.vscodeignore` controls what goes into the package. Only the compiled extension (`out/` without tests and source maps), `resources/snippets/`, the grammar, the language configuration and the top-level docs ship. `vsce package` uses `--no-dependencies`, because vsce's dependency scan calls `npm list`, which doesn't understand pnpm's `node_modules` layout. The extension has no runtime dependencies.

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
| `chore` | Other maintenance, such as regenerating snippets from the Lucee docs |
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
chore(snippets): sync with lucee docs of 2026-12-08 (fab5c15a)
```

**How it's enforced:** `pnpm install` runs the `prepare` script, which sets `git config core.hooksPath .githooks`. The `.githooks/commit-msg` hook then rejects a non-conforming message before the commit is created. If you cloned before the hook existed, run `pnpm run prepare` once. To check commits that are already made, for example on a branch before opening a pull request, run:

```sh
pnpm exec commitlint --from main --to HEAD
```

Don't bypass the hook with `git commit --no-verify`.

### Branch names

Name branches `<type>/<short-description>`, using the same types as commit messages and a lowercase, hyphenated description. For example: `feat/cfstopwatch-snippet`, `fix/grammar-script-tags`, `build/modernize-toolchain`, `docs/contributing-guide`. Pick the type that fits most of the branch's commits.
