# Inline documentation — design

Date: 2026-12-19. Status: draft, reviewed.

Covers roadmap Phase 1 items "Inline documentation" and "Target Lucee version", and issue [#12](https://github.com/ilich/vscode-coldfusion/issues/12).

## Intent

Issue #12 asks for inline help for tags and functions, like the CFML package for Sublime Text: hover over a function and see its signature, description and parameters. CFML developers look up built-ins constantly; today they have to leave the editor and search docs.lucee.org. The extension should answer that question where the cursor is, offline, from the Lucee docs it already bundles, and open the full page on docs.lucee.org when they want more.

The documentation should match the Lucee version the project runs on. Projects that use CommandBox say so in `server.json`; projects without one get the latest Lucee.

## Goals

1. **Hover documentation** in `cfml` and `cfscript` documents for:
   - built-in functions (`arrayAppend(`);
   - member functions (`items.append(`): the receiver's type is unknown, so the hover lists every built-in that has a member function of that name (for example `arrayAppend` and `structAppend`), each with its own section;
   - tag names: `<cfquery` and `</cfquery` in markup, and the script form (`query name="q" { … }`, `http url="…";`) inside CFScript;
   - tag attributes: the attribute name inside a `<cfxxx …>` tag or a script-form tag.
2. **Hover content** (Markdown): the syntax in a code block, the description, parameters or attributes (name, type, required or optional, default, aliases), the return type for functions, "Introduced in Lucee X" when the docs give a version, and a "Lucee documentation" link to the docs.lucee.org page. An attribute hover shows only that attribute, plus the tag name and link.
3. **Version awareness.** When the docs give an introduced-in version and the project's target Lucee version is older:
   - for the function or tag itself, the hover starts with a warning: "Needs Lucee 7.0.2. This project uses Lucee 6.2 (server.json).";
   - for a single parameter or attribute *(my call)*, the note goes next to that parameter ("needs Lucee 7.0.2"), not at the top, because an optional parameter added later doesn't make the function unavailable. An attribute hover for such an attribute shows the note at its top.
4. **"CFML: Open Lucee Documentation" command** (`cfml.docs.open`), in the editor context menu for `cfml` and `cfscript`, with no default key binding. It opens the docs.lucee.org page of the function, member function or tag at the cursor in the browser. *(My call)* For a member function this is the page of the built-in it belongs to (`items.append` → the `arrayAppend` page): the export gives only that URL, and the separate member-function pages on docs.lucee.org would mean guessing their URLs. With several member-function matches it shows a quick pick. When nothing at the cursor matches, it shows a quick pick of all functions and tags.
5. **Target Lucee version from `server.json`.** For the workspace folder that contains the document, read `app.cfengine` with the existing `readServerJsonEngine` / `serverEngine` in `src/lucee/serverJson.ts`. `lucee@<version>` gives the target version. No `server.json`, no `app.cfengine`, plain `lucee`, a version that can't be parsed (`be`, a URL, a range we can't read), or another engine all mean "latest Lucee": no version warnings. Re-read when `server.json` changes. No new setting.

## Non-goals

- Hover for user-defined functions, components and variables: Phase 2, from the Lucee language server.
- Signature help, completion changes, or filtering snippets by version: the roadmap's language-data and target-version work for snippets comes later.
- Adobe ColdFusion documentation or cfdocs: the extension is Lucee-only for now.
- Fetching documentation over the network.
- Deprecation warnings: the docs export has no structured deprecation data.
- Ticking the roadmap's "Target Lucee version" item: this work reads the version for hover only. The item stays open until snippets follow the version too *(my call)*.

## Anti-goals

- A popup on something that isn't a built-in: a hover over your own `function append()` call, a variable named `query`, or a word inside a string or comment must stay quiet. A wrong popup is worse than none.
- Noticeable typing or hover lag. The docs file is loaded once and indexed by lower-cased name.
- Hand-edited generated data.

## Constraints

- Follows CLAUDE.md: generated files come from `scripts/lucee-docs.mts` via `pnpm run sync:lucee-docs` and are never hand-edited; sync tests pass `--out`/`--grammar` (and the new docs output path) pointing at temporary files; unit tests don't touch the network.
- Works with the existing `cfml.snippets.enabled` setting off: hover and the command don't depend on snippets.
- Function-name casing follows the existing `functionName()` normalisation (camelCase), so hover and snippets agree.
- CFML names are case-insensitive: `ARRAYAPPEND(` and `arrayappend(` match.

## Approaches

- **A. Reuse the snippet data.** Hover and the command read the Markdown already in `resources/snippets/*.json`. Least work and no new file, but no member functions, no structured parameters, no introduced-in versions, and the text is shaped for completion. The language-data roadmap item would redo it.
- **B. Generate a structured docs file (chosen).** The sync also writes `resources/docs/lucee.json`: one entry per function and tag with its data. Hover and the command read it; snippets stay as they are. More work now, about 1 MB more before compression, but it is the base for the later language-data and version work.
- **C. Fetch docs.lucee.org on hover.** Rejected: needs the network and adds latency.

The user chose B.

## Design

### Generated docs file

`scripts/lucee-docs.mts` gains a builder that turns the loaded Lucee docs into `resources/docs/lucee.json`, and `scripts/sync-lucee-docs.mts` writes it alongside the snippets and grammar (with a `--docs` output option, and `--only docs`). Each entry keeps what the export has:

- `name` (functions in the normalised camelCase; tags as `cfquery`), `kind` (`function` or `tag`);
- `syntax`, `description`, `returns` (functions);
- `params`: name, type, required, default, aliases, description, introduced-in version;
- `member`: member-function name and receiver type, when the export has `member_details`;
- `since`: the introduced-in version, omitted when the export's `minimum_version` is empty;
- `url`: the docs.lucee.org page;
- whether a tag requires or allows a body, if that is cheap to carry (useful later, not used by hover).

The file records the docs date and SHA-1 the sync used, like the commit message does today. The exact JSON shape (array or map, field names) is the builder's call.

### Extension

- A data source loads `resources/docs/lucee.json` once and indexes functions, tags (with and without the `cf` prefix) and member functions by lower-cased name.
- A hover provider for `CFML_LANGUAGES` decides what the word at the position is (function call, member call, tag name, attribute) and builds the Markdown.
- **Where function hover fires** *(my call)*. `ScriptContext` only tells `<cfscript>`/`<script>` regions apart, so the resolver needs a small CFML scanner for markup (tag bounds, strings, comments, `#…#`). Function hover fires where CFML evaluates expressions:
  - CFScript (`<cfscript>` blocks, script components, `.cfs` files), outside strings and comments;
  - expressions inside CFML tags: `<cfset …>`, `<cfif …>`, `<cfelseif …>`, `<cfreturn …>` and other tags whose body is an expression;
  - inside `#…#` anywhere CFML evaluates it: in `<cfoutput>` text, in attribute values (`<cfloop array="#arrayNew(1)#">`) and in strings (`"#dateFormat(now())#"`), including inside `<cfquery>` SQL.
  
  It stays quiet in plain HTML text, in SQL and JavaScript outside `#…#` (where `max(`, `left(`, `replace(` are not CFML), in strings outside `#…#`, and in comments (`<!--- --->`, `//`, `/* */`).
- Other rules that keep it quiet:
  - a function call whose name is defined in the same document (`function name(` in script, `<cffunction name="name"` in markup): no hover;
  - a call preceded by `.` is a member call and never matches a plain built-in.
- **Script-form tags** *(my call)*. In CFScript, a bare word is a tag when it is in statement position and followed by an attribute (`name=`), `{`, `;` or a bare value (`throw "msg";`, `include "x";`). Control-flow keywords never show tag docs: `if`, `else`, `for`, `while`, `do`, `switch`, `case`, `default`, `break`, `continue`, `return`, `try`, `catch`, `finally`, `rethrow`, `abort`, `exit`. Declarations that work like tags (`component … {`, `interface {`, `property name=…;`) do show their tag's attributes. When the word is followed by `(` it is a function call, so names shared by a tag and a function (`dump`, `query`, `throw`, …) show the function in `throw(…)` and the tag in `throw "msg";`.
- A version service returns the target Lucee version for a document's workspace folder, cached per folder and cleared by a `server.json` file watcher.
- Version comparison: the docs use versions like `7.0.2.94`; `server.json` versions are like `6.2`, `6.2.1`, `6.2.1+15` or `6.2.1.15`. Compare numerically part by part, treating missing parts in the target as "any": `6.2` is older than `7.0.2.94`, and `7.0` is not treated as older than `7.0.2.94` (no warning when unsure).
- The command reuses the hover's word resolution and opens the URL with `vscode.env.openExternal`.

### Tests

- Unit tests (`node --test`) for the docs builder: fields, member functions, missing versions, casing, and the sync writing the docs file to a temporary path.
- VS Code tests for hover (function, member function with two matches, markup tag, script tag, attribute, version warning with and without `server.json`, and the quiet cases above) and for the command (it calls `openExternal` with the right URL; stubbed).
- Unit or VS Code tests for version parsing and comparison.

### Documentation

README (user-facing: hover, the command, the `server.json` version), CHANGELOG, CONTRIBUTING.md (the sync now also writes `resources/docs/lucee.json`), and CLAUDE.md's list of generated files.

## Left to the builder

- The docs file's exact shape and whether to minify it.
- The Markdown layout of the hover, within the content listed above.
- How the hover finds the enclosing tag for an attribute.
- Where the new classes live (`src/data/`, `src/editor/providers/`, a new `src/docs/` folder).
