# CFML parser and language server: design

Date: 2027-01-01. Status: draft for review. Roadmap: [Phase 2](../../ROADMAP.md#phase-2-language-server-and-code-intelligence), first slice.

## Intent

Phase 2 gives the extension a real understanding of CFML code. Lucee has no working language server (see the roadmap), so we build our own, in TypeScript, shipped inside the extension, with no Java and no running server needed.

Everything in Phase 2 rests on the parser, so this slice builds the parser, the Lucee tag data it needs, the conformance tests against Lucee, and the language server shell, and ships the first features that need nothing more than one parsed file.

The parser is for an editor, not a compiler. The user's words: make sure the parser works for the editor. Lucee's own parser stops at the first error and parses whole files; ours must keep going through broken and half-typed code, give every node an exact range, and stay fast while you type. It must read CFML the way Lucee does, which we learn from Lucee's behaviour, not by copying its design or its code.

## Goals

1. A CFML parser in TypeScript that reads templates (`.cfm`, `.cfml`), components (`.cfc`, tag or script), and script files (`.cfs`) into one syntax tree with source ranges.
2. **Error tolerant:** it never throws. On any input, including half-typed code, it returns a tree for everything it could read plus a list of syntax errors, and text after an error is still parsed.
3. **Incremental:** after an edit, it re-parses only the smallest enclosing region whose boundaries the edit didn't touch, and the result is identical to a full parse.
4. **Lucee's language:** accepts what Lucee 7 accepts, following the behaviour documents in [docs/parser/lucee-behaviour](../../parser/lucee-behaviour/README.md), and the tag data from Lucee (which tags have bodies, which can be written in script and how).
5. **Checked against Lucee:** conformance tests compare our tree with Lucee's `astFromString()` output on a set of fixture files.
6. A **language server** in its own process, started by the extension over the standard protocol, with the first features:
   - document outline and breadcrumbs
   - folding
   - smart selection (expand and shrink selection)
   - auto-closing CFML tags, linked editing of opening and closing tag names, and a Go to Matching Tag command
   - syntax errors as diagnostics, off by default while experimental

## Non-goals (later slices)

- Anything that needs more than one file: workspace index, go to definition, workspace symbols, find references, hierarchies, code lens.
- Completion, signature help, hover for user code, inlay hints, type inference, semantic highlighting.
- HTML, CSS, JavaScript and SQL features inside CFML files, and auto-closing HTML tags.
- Moving the existing features (hover docs, snippets, DocBox, comment command) into the language server. They keep working as they do.
- Formatting, semantic checks and lint rules (Phase 3).

## Anti-goals

This fails, even if it technically works, if:

- The parser throws, hangs or returns nothing on some input, or a typing burst makes the editor lag.
- Syntax errors appear on code that Lucee runs. A false error is worse than a missed one.
- Any of Lucee's Java is read while implementing, or translated into our code. The extension is MIT; Lucee is LGPL 2.1.
- The first release ships a language server that needs setup, Java or a server.

## Constraints

- pnpm, Node 24, TypeScript 7 strict, oxlint and oxfmt, as in CLAUDE.md. `pnpm run check` and `pnpm test` must pass.
- Today the extension has no runtime dependencies, is compiled by `tsc` to `out/`, and `vsce` packages it with `--no-dependencies`. The language server needs `vscode-languageclient` and `vscode-languageserver` at runtime.
- `engines.vscode` is `^1.146.0`.
- Unit tests must not touch the network or need Java. The Lucee docs tests already follow this rule.
- The parser must not depend on `vscode`, so it can run in the server, in plain-Node tests and, later, in other editors.
- Commits follow Conventional Commits; work goes on a feature branch and a pull request.

## Approaches considered

| Approach | Trade-off | Outcome |
| --- | --- | --- |
| Use Lucee's language server bridge with a CFML handler | Needs a running Lucee 7 server; every feature written in CFML; the handler doesn't exist | Rejected (roadmap) |
| BoxLang language server | Mature, but reads CFML as BoxLang does and needs Java 21 and the BoxLang runtime | Rejected (roadmap) |
| tree-sitter-cfml through WebAssembly | Least work, error tolerant and incremental already, MIT; not TypeScript, depends on another project, Lucee coverage unknown | Rejected: the user chose our own parser |
| Port Lucee's Java parser to TypeScript | Fast start, but stops at the first error and parses whole files, is tied to Lucee's bytecode and tag library classes, and would make our parser a derived work of LGPL code | Rejected |
| **Our own parser, designed for the editor, learned from Lucee's behaviour** | Most work up front, full control, MIT, fits the editor | **Chosen** by the user |

How we learn from Lucee without copying it: four analysis agents read Lucee's parser (commit `9276b44`) and wrote behaviour documents in their own words ([docs/parser/lucee-behaviour](../../parser/lucee-behaviour/README.md)). The implementation works only from those documents and from tests, never from Lucee's Java.

## Design

### Shape

```text
VS Code extension (src/cfmlMain.ts)
  └─ language client ──IPC──▶ language server process (src/server/)
                                 ├─ document store: text, version, tree
                                 ├─ features: symbols, folding, selection,
                                 │  linked editing, auto-close, matching tag,
                                 │  diagnostics
                                 └─ parser (src/parser/)  ◀── tag data (resources/docs/lucee.json)
```

- `src/parser/`: the parser. No `vscode` import and no Node-only APIs, so it also works in a browser or web worker later.
- `src/server/`: the language server, built on `vscode-languageserver`. It keeps the latest text, version and tree of each open document, re-parses on change, and answers requests from the tree.
- `src/client/` (or inside `cfmlMain.ts`): starts the server with `vscode-languageclient` over IPC, for the `cfml` and `cfscript` languages, plus the small client-side parts (auto-close and the matching-tag command, which have no standard protocol request).

### Packaging (my call)

Bundle the extension and the server with **esbuild** into two files (for example `dist/extension.js` and `dist/server.js`), and point `main` at the bundle. `vsce --no-dependencies` stays correct, because the bundles contain the dependencies. `tsc` stays as the type checker and as the build for the VS Code tests. `.vscodeignore` excludes `out/` and `node_modules/` from the package.

### The parser

**Input and output.** `parse(text, kind, options)`, where `kind` is template, component or script (from the file extension, with Lucee's rule for detecting a script component in a `.cfc`, see 01-tags §4.16). It returns a tree, a list of syntax errors, and the tokens. It never throws.

**Positions.** Offsets are UTF-16 code units from the start of the text, the same as JavaScript strings and LSP positions. Every node and token has a `start` and an `end` (exclusive). Lines and columns are computed from a line index when needed. We don't copy Lucee's column quirk (0-based on line 1, 1-based elsewhere); the conformance adapter converts.

**Lossless tokens.** The scanner keeps every character: tokens plus trivia (whitespace, comments, template text). Concatenating all tokens and trivia gives back the input exactly. This is what later lets the formatter (Phase 3) and refactorings work from the same tree, and tests can check it on every input.

**Scanner modes.** CFML switches language inside one file, so the scanner has modes, and the parser tells it which mode it's in: template text; inside a tag (name, attributes); script; expression; string (with `#…#` interpolation); and the bodies Lucee reads in a special way (`cfscript`, tag islands with three backticks, comments `<!--- --->`, which nest). Whether `#…#` is live in template text follows Lucee: only inside `cfoutput`, `cfquery` and the other cases in 01-tags §4 (hashes).

**Parsing.** Hand-written recursive descent for templates and statements, and precedence climbing (Pratt) for expressions, with the precedence table in 03-expressions §3. Lucee's own rule order matters where the language is ambiguous (for example, which statement rule is tried first, 02-script-statements §1), and the parser follows it.

**The tree.** Typed nodes with a `kind` field, a range, and named children. Tags keep a generic shape (name, attributes, body, end tag) with dedicated nodes where the structure matters: components, interfaces, functions, arguments, properties, `cfif`/`cfelseif`/`cfelse`, `cfscript`, `cfset`-style tags whose attribute is an expression, and tags in script in both forms. The builder picks the node names; they should read naturally, and the conformance adapter maps them to Lucee's names (04-ast-format §4).

**Error recovery.** The parser never gives up on a file:

- Missing pieces become *missing* nodes with an error ("expected `)`"), and parsing continues as if they were there.
- Unexpected tokens are skipped into an *error* node until a synchronisation point: in script, a `;`, a `}`, or a keyword that starts a statement on a new line; in templates, the next `<cf`, `</cf` or `<!---`; in expressions, the closing bracket or quote that the enclosing construct is waiting for.
- Tags use a stack. A tag whose body is optional and has no end tag closes implicitly, and what follows becomes its siblings, as in Lucee (01-tags §4, bodies). An end tag that doesn't match the open tag closes the open tags down to the matching one and reports each unclosed one; an end tag with no open tag is reported and skipped.
- An unclosed string, comment or `cfscript` ends at the end of the file with one error, not a cascade.
- Only one error is reported per recovery, so a single typo doesn't produce a screen of errors.

**Incremental re-parsing.** On an edit, the parser finds the smallest *reusable region* containing the edit: a function or component body, a `{…}` block, a `cfscript` body, or the body of a block tag. If the edit didn't touch the region's delimiters and the text just before and after it would scan the same way, only that region is re-parsed and spliced in, and the ranges after it shift. Otherwise it parses the whole file. The rule that keeps this safe: **an incremental parse must give exactly the same tree and errors as a full parse of the new text.** A test applies random edits to fixture files and checks that on every edit.

**Performance targets.** On a recent laptop: a full parse of a 2,000-line file under 20 ms, of a 20,000-line file under 200 ms, and an incremental re-parse after a keystroke under 5 ms. The server debounces changes (about 100 ms, to be tuned), throws away results for stale document versions, and skips parsing files over a size limit (5 MB) with a message in the log. A benchmark script reports these numbers on fixtures and on a local corpus.

**Which Lucee to follow (my call).** The parser follows what a real Lucee compile accepts, not `astFromString()`'s AST mode, because "never flag code Lucee runs" is about compiles. Where AST mode differs (04-ast-format §4.9: it tolerates unknown tags, reads unquoted attribute values as expressions, skips some errors), the conformance adapter converts or the difference is listed as known. Unknown tags are never a syntax error for us anyway, since they may be custom tags or extension tags. Unquoted attribute values keep their raw text in the tree, so both readings stay possible; the engine settings (`handleUnquotedAttrValueAsString`, `dotNotationUpperCase`) are parser options with Lucee's defaults.

**Lucee versions (my call).** The parser accepts the syntax of the newest Lucee 7 for every file, whatever version `server.json` names. Being more permissive than an older Lucee never flags working code, and "this syntax needs Lucee 7" is a Phase 3 diagnostic. So there is no version option in the parser now; the tag data records the Lucee version only where the docs give one.

**Lucee quirks.** The behaviour documents list places where Lucee behaves oddly, probably by accident: for example `1 + f()(2)` parsing as `(1 + f())(2)`, `a ? .5 : 1` read as safe navigation, `else;` not being an `else`, and the asymmetric `case` boundary. Where real code can't depend on a quirk, the parser does the sensible thing and the difference is listed in `docs/parser/deviations.md` and in the conformance test's list of known differences. Where code might depend on it, the parser copies Lucee. The builder decides each case, with the rule "never flag code Lucee runs".

### Tag data from Lucee

`resources/docs/lucee.json` already has each tag's body rule (`none`, `optional`, `required`) for all 123 documented tags, including extension tags. The parser also needs, for the core tags, what only Lucee's tag library definition file (`core-base.tld`) says: whether and how a tag can be written in script (none, single value, or name-value attributes), and whether its body is parsed differently (script, or read as raw text).

- `pnpm run download:lucee-docs` also downloads `core-base.tld` from the Lucee repository at a pinned commit into `vendor/`, and `pnpm run sync:lucee-docs` adds the facts to `resources/docs/lucee.json`. The commit SHA goes in the sync output and the commit message, as for the docs.
- Tags not in `core-base.tld` (from extensions) use the docs body rule and the generic script form.
- Tests for the sync use small hand-written TLD fragments and never the network, like the existing docs tests.
- The parser takes the tag data as an input, so its tests can pass a small fixed set.

### Conformance with Lucee

- **Goldens, generated offline.** A developer script (`pnpm run conformance:goldens`) runs a pinned Lucee 7 jar with Java, calls `astFromString()` on each fixture, and writes the result next to it as JSON. The goldens are committed. Normal tests and CI only read them, so neither needs Java. This is a change from the roadmap's "runs in CI with Java": it gives the same check with less CI setup. The script doesn't touch the user's CommandBox or Lucee servers.
- **Fixtures** are small files we write: the inputs of Lucee's own `astFromString` tests (described in 04-ast-format §7), the syntax in our grammar tests, and the cases in 04-ast-format §8.6. No third-party code is committed.
- **Comparison.** An adapter turns our tree into Lucee's shape, then both sides are normalised and compared as described in 04-ast-format §8: node types, structure and order, operators, literal values and tag names first; positions (by offset) in a later step. Known, intended differences are listed with a reason.
- **Open questions** in the behaviour documents that need a live engine are answered while generating the first goldens, and the documents are corrected. This happens first, before the parser is written. The user has agreed to a Lucee 7 jar being downloaded into `vendor/` and run locally with Java for this: a one-off process with no web server, nothing in CommandBox.
- **Tried and working** (1 January 2027): Lucee 7.1.2.195's light jar (`https://cdn.lucee.org/lucee-light-7.1.2.195.jar`, 21 MB, SHA-256 `b8800b15…2f17`; Maven Central has only a core patch for this release), plus `jakarta.servlet-api` 6.0.0, `jakarta.servlet.jsp-api` 3.1.1 and `jakarta.el-api` 5.0.1 from Maven Central, all in the git-ignored `vendor/lucee/`. A small Java program creates Lucee's JSR-223 script engine (`lucee.runtime.script.CFMLScriptEngineFactory`) and evaluates `serializeJSON(astFromString(…))`; `-Dlucee.base.dir` keeps Lucee's server folder outside the repository. It runs on the installed Java 27, and takes about 0.6 s a run after the first start. Lucee's own script runner (`java -jar`) fails to find the engine without the Jakarta jars, so the goldens script uses the Java program.
- **Local corpus (not in CI).** A script fetches a list of open-source CFML projects into the git-ignored `vendor/`, and a test run over it checks that the parser never throws, stays within the performance targets, and reports few errors. It's for finding problems, not a pass/fail gate in CI.

### The first features

All come from the tree of one document.

- **Outline and breadcrumbs** (`textDocument/documentSymbol`): components, interfaces, functions, properties, static blocks and sub-components in script and tag syntax; in templates, also named queries and the nesting of CFML tags with bodies. Names and detail text (for example a function's arguments) come from the tree.
- **Folding** (`textDocument/foldingRange`): tag bodies, blocks, comments, multi-line strings and arrays and structs.
- **Smart selection** (`textDocument/selectionRange`): from the token under the cursor out through the enclosing nodes.
- **Linked editing** (`textDocument/linkedEditingRange`): the names of an opening CFML tag and its end tag change together.
- **Auto-close:** typing `>` after an opening CFML tag whose body is required or optional inserts the end tag; typing `</` completes the name of the nearest open tag. There is no standard protocol request for this, so it works the way VS Code's HTML extension does: the client asks the server through a custom request and inserts the text. On by default, with a setting to turn it off.
- **Go to Matching Tag:** a command that moves the cursor between an opening and closing CFML tag, through a custom request.
- **Syntax errors** (`textDocument/publishDiagnostics`): from the parser, behind `cfml.diagnostics.syntax.enabled`, **off by default** while experimental. It is on in our own tests and for anyone who wants to try it, and becomes the Phase 3 "syntax errors as you type" item once the conformance tests and the corpus give confidence.

Settings: `cfml.languageServer.enabled` (default on), so users can switch the whole server off if it causes trouble, and `cfml.languageServer.trace.server` for debugging.

### Testing

- **Parser unit tests** in plain Node (no VS Code), one group per construct, taken from the examples in the behaviour documents: the tree and the errors for each input. Plus, on every test input: the tokens round-trip to the input exactly, the parser doesn't throw, and every node's range lies within its parent's.
- **Recovery tests:** deliberately broken and half-typed inputs (every prefix of a fixture file, for instance), checking that the parser finishes, reports sensible errors, and still finds the declarations after the break.
- **Incremental tests:** random edits to fixtures, comparing the incremental result with a full parse.
- **Conformance tests** against the goldens, as above.
- **Sync tests** for the TLD facts, as for the docs.
- **VS Code tests** for the features: outline, folding, selection, linked editing, auto-close, the matching-tag command, and that diagnostics appear only when the setting is on.

### Documentation

- README: the new features and settings (user-facing).
- CHANGELOG: the new features.
- CONTRIBUTING: the parser's layout and how it is tested, the behaviour documents and the clean-room rule, the goldens script, the corpus script, the bundling.
- CLAUDE.md: the rule not to read or translate Lucee's Java when changing the parser, and that the goldens come from a developer script.
- The roadmap: tick the items this slice completes, and update the conformance item (goldens generated offline).

### Pull requests (my call)

Two pull requests, each passing `pnpm run check` and `pnpm test` on its own:

1. **Parser:** the parser, the tag data sync, the conformance goldens and tests, the benchmark and corpus scripts, and the developer documentation. No user-visible change, so no CHANGELOG entry.
2. **Language server:** the esbuild bundling, the client and server, the features and settings, and the README, CHANGELOG and roadmap updates.

## Left to the builder

- Node and token names, the internal data structures of the tree, and how tokens and trivia are stored.
- The exact synchronisation heuristics and error messages, within the rules above.
- How reusable regions are found and spliced, within the "same as a full parse" rule.
- Which Lucee quirks to copy and which to correct, within "never flag code Lucee runs", each recorded in `deviations.md`.
- The Lucee jar version for goldens (a 7.x release, recorded with the goldens), and how the goldens script runs it.
- The file layout inside `src/parser/` and `src/server/`, the debounce time, and how parser tests are run in plain Node.
- The order of work, and how it is split between subagents. The natural split: shared tree, token and error types first; then the scanner, expressions, script statements and templates in parallel against those types; then recovery, incremental parsing, conformance, tag data and the server features.
