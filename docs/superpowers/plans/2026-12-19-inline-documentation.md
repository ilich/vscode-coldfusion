# Inline Documentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hover documentation for Lucee built-in functions, member functions, tags and attributes, and a "CFML: Open Lucee Documentation" command, from a structured docs file generated from the Lucee docs, aware of the project's Lucee version in `server.json` (issue #12).

**Architecture:** `pnpm run sync:lucee-docs` gains a `docs` target that writes `resources/docs/lucee.json`. In the extension, a pure scanner (`src/docs/cfmlSymbols.ts`) decides what the word at an offset is (function call, member call, tag, attribute) and whether CFML evaluates code there; a data source indexes the docs file; a version module reads the target Lucee version from `server.json`; a hover provider and a command combine them.

**Tech Stack:** TypeScript 7 (`strict`), VS Code API `^1.146.0`, Node `node:test` for `scripts/`, mocha (`@vscode/test-cli`, `tdd` UI) for `src/test/`.

**Spec:** `docs/superpowers/specs/2026-12-19-inline-documentation-design.md`

## Global Constraints

- Generated files (`resources/docs/lucee.json`, `resources/snippets/*.json`, the grammar tag list) are produced only by `pnpm run sync:lucee-docs`; never hand-edit them.
- Sync tests always pass temporary paths for every output (`--out`, `--grammar`, and the new `--docs-out`); unit tests never touch the network.
- `scripts/*.mts`: erasable TypeScript only, `import type` for types, `.mts` extension in relative imports. Types shared with `src/` are imported from `src/` with `import type` and a `.ts` extension, as `lucee-docs.mts` already does for `ISnippet`.
- Function names use the existing `functionName()` camelCase normalisation; all lookups are case-insensitive.
- Hover and the command work with `cfml.snippets.enabled` off; they work offline.
- No new setting. No new runtime dependency.
- Before each commit: `pnpm run check` and the relevant tests; before the last commit, `pnpm test`. Conventional Commits, lowercase subject, header ≤ 100 characters, never `--no-verify`.
- Copy fixed by the spec: command title `CFML: Open Lucee Documentation` (category `CFML`, title `Open Lucee Documentation`), id `cfml.docs.open`; hover link text `Lucee documentation`; top warning `Needs Lucee <since>. This project uses Lucee <target> (server.json).`; introduced line `Introduced in Lucee <since>`; per-parameter note `needs Lucee <since>`.

## Decisions this plan adds to the spec

- The sync's output option for the docs file is `--docs-out` (the spec said `--docs`, but `--docs` is already the input folder), and the target name is `docs` (`--only docs`).
- Docs file shape: `DocsFile` below, written with `JSON.stringify(file, null, 4) + "\n"` like the snippets (`resources/` is excluded from oxfmt).
- Versions are displayed with at most three parts (`7.0.2.94` → `7.0.2`).
- The pure scanner is tested through the VS Code test runner (it has no `vscode` import, but `src/` is compiled by `tsc` and only `src/test` runs there).

## Review Focus

1. **A `#` inside a string that isn't an expression** (`"##"`, `"color: #fff"` in a `<cfoutput>`, an unterminated `#`): must not throw or make the scanner think everything after is code. Test in Task 3.
2. **Unclosed constructs while typing** (`<cfset x = arrayLen(` at end of file, an unterminated string, `<!--- ` without its end): hover still resolves what it can and never throws. Test in Task 3.
3. **Nested CFML comments** (`<!--- a <!--- b ---> still comment --->`): Lucee nests them, so a word after the inner `--->` is still a comment. Test in Task 3.
4. **`server.json` that is invalid, names `adobe@2025`, `lucee@be`, `lucee@^6.2`, or is missing**: no warning (latest Lucee), no error popup. Test in Task 2.
5. **Untitled documents and files outside any workspace folder**: hover works, assuming the latest Lucee. Test in Task 4.

---

### Task 1: Generate `resources/docs/lucee.json`

**Files:**
- Create: `src/docs/docsFile.ts` (types only)
- Modify: `scripts/lucee-docs.mts` (types for the extra export fields; `buildDocsFile`)
- Modify: `scripts/sync-lucee-docs.mts` (target `docs`, option `--docs-out`, usage comment)
- Create: `scripts/sync-lucee-docs.test.mts`
- Modify: `scripts/lucee-docs.test.mts`
- Generate: `resources/docs/lucee.json`
- Modify: `CONTRIBUTING.md` ("Syncing with the Lucee docs"), `CLAUDE.md` (generated-files bullet)

**Interfaces:**
- Produces (`src/docs/docsFile.ts`):

```ts
export interface DocParam {
    name: string;
    type: string;
    required: boolean;
    /** Omitted when the export has none (empty string or boolean false). Zero and "false" are kept as text. */
    default?: string;
    /** From the comma-separated `aliases`, trimmed, empty entries dropped. Omitted when none. */
    aliases?: string[];
    description?: string;
    /** `minimum_version`, omitted when empty. */
    since?: string;
}
export interface DocEntry {
    /** Functions: functionName() camelCase. Tags: lower-case with the cf prefix, e.g. "cfquery". */
    name: string;
    syntax: string;
    description: string;
    /** Functions only, omitted when missing. */
    returns?: string;
    params: DocParam[];
    /** From `member_details`, functions only. */
    member?: { name: string; type: string };
    /** `engines.lucee.minimum_version`, omitted when empty. */
    since?: string;
    /** `engines.lucee.docs`. Entries without it are skipped. */
    url: string;
    /** Tags only. */
    body?: "required" | "optional" | "none";
}
export interface DocsFile {
    /** describeSource() of the export, e.g. "lucee-docs-json.zip of …, SHA-1 fab5c15a"; omitted when unknown. */
    source?: string;
    functions: DocEntry[];
    tags: DocEntry[];
}
```

- Produces (`scripts/lucee-docs.mts`): `export function buildDocsFile(docs: LuceeDocs, source?: string): DocsFile`.
- Produces (`scripts/sync-lucee-docs.mts`): `run(argv)` accepts `--only docs` and `--docs-out <file>` (default `resources/docs/lucee.json`); with no `--only`, all three targets run.

- [ ] **Step 1: Write the failing builder tests** in `scripts/lucee-docs.test.mts`, `describe("buildDocsFile")`, using in-memory `LuceeDoc` objects:
  - `test("keeps syntax, description, returns, member function, version and link")`: a function `{ name: "ArrayAppend", type: "function", syntax: "arrayAppend(array, value)", returns: "boolean", member_details: { name: "append", type: "array", returns: "array" }, engines: { lucee: { docs: "https://docs.lucee.org/reference/functions/arrayappend.html", minimum_version: "6.0.0.105" } }, params: [...] }` → entry `name === "arrayAppend"`, `member` deep-equals `{ name: "append", type: "array" }`, `since === "6.0.0.105"`, `url` as given, `returns === "boolean"`.
  - `test("omits empty versions, missing returns and member details")`: `minimum_version: ""` → `!("since" in entry)`; no `returns` → `!("returns" in entry)`; no `member_details` → `!("member" in entry)`.
  - `test("parameters: aliases split, defaults as text, per-parameter version")`: `aliases: "a, b,"` → `["a", "b"]`; `default: false` → no `default`; `default: 0` → `"0"`; `default: "false"` → `"false"`; param `minimum_version: "7.0.0.1"` → `since === "7.0.0.1"`.
  - `test("tags are lower-case with the cf prefix and keep body")`: tag `{ name: "cfQuery", type: "tag", body: "required", ... }` → `name === "cfquery"`, `body === "required"`.
  - `test("skips entries without a docs link and records the source")`: an entry with no `engines.lucee.docs` is absent; `buildDocsFile(docs, "x.zip, SHA-1 1234").source === "x.zip, SHA-1 1234"`.

- [ ] **Step 2: Run** `node --test scripts/lucee-docs.test.mts` — Expected: FAIL, `buildDocsFile` is not exported.

- [ ] **Step 3: Implement.** Create `src/docs/docsFile.ts` with the interfaces above. In `scripts/lucee-docs.mts`, extend `LuceeDocParam` with `minimum_version?: string`, and `LuceeDoc` with `syntax?: string`, `member_details?: { name: string; type: string }` and `engines?: { lucee?: { docs?: string; minimum_version?: string } }`; add `buildDocsFile`, reusing `functionName()` and the existing default-value rules (`defaultValue()`).

- [ ] **Step 4: Run** `node --test scripts/lucee-docs.test.mts` — Expected: PASS.

- [ ] **Step 5: Write the failing sync tests** in a new `scripts/sync-lucee-docs.test.mts`. In `before`, write two export files (one function, one tag) into a `fs.mkdtempSync` folder; every `run()` call passes `--docs <tmp>`, `--out <tmp>/snippets`, `--grammar <tmp copy of syntaxes/cfml.tmLanguage>` and `--docs-out <tmp>/lucee.json`:
  - `test("--only docs writes only the docs file")`: `written` deep-equals `[<tmp>/lucee.json]`; the file parses as a `DocsFile` with one function and one tag; `<tmp>/snippets` does not exist.
  - `test("without --only, writes snippets, docs and the grammar")`: `written` contains the two snippet files and `lucee.json`; `output` contains `"Wrote"` and `"lucee.json"`.
  - `test("rejects an unknown --only")`: `assert.throws(() => run([..., "--only", "nope"]), /--only must be one of: snippets, grammar, docs/)`.

- [ ] **Step 6: Run** `node --test scripts/sync-lucee-docs.test.mts` — Expected: FAIL.

- [ ] **Step 7: Implement** the `docs` target and `--docs-out` option in `scripts/sync-lucee-docs.mts`: `TARGETS = ["snippets", "grammar", "docs"]`; write `JSON.stringify(buildDocsFile(docs, source && describeSource(source)), null, 4) + "\n"`, creating the folder; add `Wrote <file> (<n> functions, <m> tags)` to the output; update the usage comment.

- [ ] **Step 8: Run** `pnpm run test:unit` — Expected: PASS.

- [ ] **Step 9: Generate the file.** `ls vendor/lucee-docs >/dev/null || pnpm run download:lucee-docs`, then `node scripts/sync-lucee-docs.mts --only docs`. Expected output ends with `Wrote resources/docs/lucee.json (840 functions, 119 tags)` (counts may differ by the entries without a link; note them). `git status` shows no change to `resources/snippets/` or the grammar.

- [ ] **Step 10: Document.** CONTRIBUTING.md "Syncing with the Lucee docs": the sync also writes `resources/docs/lucee.json` (hover and the docs command), `--only docs` and `--docs-out`. CLAUDE.md: add `resources/docs/lucee.json` to the generated-files bullet, and `--docs-out` to the temporary-paths rule.

- [ ] **Step 11: Check and commit.** `pnpm run check` — Expected: no errors.

```bash
git add src/docs/docsFile.ts scripts/ resources/docs/lucee.json CONTRIBUTING.md CLAUDE.md docs/superpowers/
git commit -m "feat(docs): generate a structured lucee docs file" -m "Synced with <docs date and SHA-1 from the sync output>."
```

---

### Task 2: Docs index and target Lucee version

**Files:**
- Create: `src/docs/LuceeDocs.ts`
- Create: `src/docs/luceeVersion.ts`
- Test: `src/test/LuceeDocs.test.ts`, `src/test/LuceeVersion.test.ts`

**Interfaces:**
- Consumes: `DocsFile`, `DocEntry` (Task 1); `readServerJsonEngine`, `serverEngine` from `src/lucee/serverJson.ts`.
- Produces (`src/docs/LuceeDocs.ts`):

```ts
export class LuceeDocs {
    constructor(file: DocsFile);
    /** Loads resources/docs/lucee.json (path relative to __dirname, like CfmlSnippetsDataSource). Undefined if missing or invalid. */
    static async load(): Promise<LuceeDocs | undefined>;
    function(name: string): DocEntry | undefined;      // case-insensitive
    tag(name: string): DocEntry | undefined;           // "cfquery", "CFQUERY" or "query"
    members(name: string): DocEntry[];                 // functions whose member.name matches, sorted by name
    all(): DocEntry[];                                 // functions then tags, each sorted by name
}
```

- Produces (`src/docs/luceeVersion.ts`):

```ts
/** "6.2", "6.2.1", "6.2.1+15", "6.2.1.15", "6.2.1-SNAPSHOT+15" → numbers; anything else → undefined. */
export function parseLuceeVersion(version: string): number[] | undefined;
/** True when target is older than since. Compares only as many parts as target has: "7.0" is not older than "7.0.2.94". */
export function isOlder(target: string, since: string): boolean;
/** At most three parts: "7.0.2.94" → "7.0.2". */
export function displayVersion(version: string): string;
/** The Lucee version from server.json in folderPath, or undefined for "latest Lucee". */
export function targetLuceeVersion(folderPath: string | undefined): string | undefined;
```

- [ ] **Step 1: Write the failing tests.**
  - `LuceeDocs.test.ts` (build a small `DocsFile` in the test): `test("functions are found case-insensitively")` (`function("ARRAYAPPEND")?.name === "arrayAppend"`); `test("tags are found with or without the cf prefix")` (`tag("query")` and `tag("CFQuery")` both return `cfquery`); `test("members returns every function with that member name")` (`members("Append").map(e => e.name)` deep-equals `["arrayAppend", "structAppend"]`); `test("load reads the bundled docs file")` (`(await LuceeDocs.load())?.function("arrayAppend")?.url` starts with `"https://docs.lucee.org/"`).
  - `LuceeVersion.test.ts`: `parseLuceeVersion("6.2.1+15")` → `[6, 2, 1, 15]`; `"6.2.1-SNAPSHOT+15"` → `[6, 2, 1, 15]`; `"be"`, `"^6.2"`, `"6.x"`, `""` → `undefined`. `isOlder("6.2", "7.0.2.94") === true`; `isOlder("7.0", "7.0.2.94") === false`; `isOlder("7.0.1", "7.0.2.94") === true`; `isOlder("7.1", "7.0.2.94") === false`; an unparseable `since` → `false`. `displayVersion("7.0.2.94") === "7.0.2"`, `displayVersion("6.2") === "6.2"`. `targetLuceeVersion` with temp folders whose `server.json` holds `{"app":{"cfengine":"lucee@6.2.1+15"}}` → `"6.2.1+15"`; `lucee`, `lucee@be`, `lucee@^6.2`, `adobe@2025`, `{}`, invalid JSON, no file, and `undefined` → `undefined` (Review Focus 4).

- [ ] **Step 2: Run** `pnpm run test:vscode` — Expected: compile errors / FAIL for the new suites.

- [ ] **Step 3: Implement** both modules. `targetLuceeVersion` returns the `serverEngine()` version only when its kind is `"lucee"` and `parseLuceeVersion` accepts it.

- [ ] **Step 4: Run** `pnpm run test:vscode` — Expected: PASS.

- [ ] **Step 5: Commit** after `pnpm run check`: `git commit -m "feat(docs): index lucee docs and read the target lucee version"`.

---

### Task 3: Resolve the CFML symbol at an offset

**Files:**
- Create: `src/docs/cfmlSymbols.ts` (no `vscode` import)
- Test: `src/test/CfmlSymbols.test.ts`

**Interfaces:**
- Produces:

```ts
export type DocSymbol =
    | { kind: "function"; name: string; start: number; end: number }
    | { kind: "member"; name: string; start: number; end: number }
    /** name lower-case with the cf prefix: "cfquery", also for script tags ("query" → "cfquery"). */
    | { kind: "tag"; name: string; start: number; end: number }
    | { kind: "attribute"; tag: string; name: string; start: number; end: number };

/** What the word at offset is, or undefined where no hover belongs. scriptOnly: the whole text is CFScript. */
export function resolveSymbol(text: string, offset: number, scriptOnly: boolean): DocSymbol | undefined;
/** Lower-case names of functions defined in text: `function name(` and `<cffunction name="name"`. */
export function definedFunctions(text: string): Set<string>;
/** Words that never resolve as script tags. */
export const SCRIPT_KEYWORDS: readonly string[]; // if else for while do switch case default break continue return try catch finally rethrow abort exit var
```

The scanner walks `text` from the start to `offset` and tracks these states (the spec's "where function hover fires"):
- **markup**: plain text. `#…#` is evaluated only inside `<cfoutput>…</cfoutput>` and `<cfquery>…</cfquery>` (track depth; `##` is a literal `#`).
- **CF tag** (`<cf…` up to its `>`): attribute names; quoted values are strings where `#…#` is evaluated; for `cfset`, `cfif`, `cfelseif`, `cfreturn` (and any `<cf…` whose body isn't `name=value` pairs) the content is an expression.
- **CFScript**: `<cfscript>` blocks, and everything when `scriptOnly`; strings (`'` and `"`, doubled quote escapes, `#…#` evaluated), `//` and `/* */` comments.
- **CFML comment** `<!--- … --->`, nested.
- `<script>`/`<style>` content and HTML tags are markup.

Expressions (CFScript code, CF tag expressions, `#…#`) resolve: identifier followed by optional whitespace and `(` → `function`, or `member` when preceded by `.` (optional whitespace). In CFScript statement position (after start, `;`, `{` or `}`, skipping whitespace and comments), an identifier not in `SCRIPT_KEYWORDS` followed by whitespace and then an attribute (`ident=`), `{`, `;` or a string literal → `tag`; an `ident =` later in such a statement → `attribute` of that tag. In markup, the name after `<` or `</` starting with `cf` → `tag`; an attribute name in a CF tag → `attribute`. Everything else, including strings outside `#…#` and comments → `undefined`. The resolver never consults the docs; the caller drops names the docs don't know.

- [ ] **Step 1: Write the failing tests**, one `test` per row; `|` marks the offset (strip it before calling; use a helper `at(source: string, scriptOnly = false)`). Expected results are deep-equal on `kind`/`name`/`tag` (ignore `start`/`end` except in the first test, which checks `start`/`end` cover `arrayLen`):

| Source | scriptOnly | Expected |
| --- | --- | --- |
| `<cfset n = array\|Len(items)>` | false | function `arrayLen` |
| `<cfif len\|(x) gt 0>` | false | function `len` |
| `<cfoutput>#dateF\|ormat(now())#</cfoutput>` | false | function `dateFormat` |
| `<cfloop array="#arrayN\|ew(1)#" item="i">` | false | function `arrayNew` |
| `<cfquery name="q">SELECT ma\|x(id) FROM t WHERE x = #val\|(y)#</cfquery>` (two cases) | false | `max` → undefined; `val` → function |
| `<p>max\|(a, b)</p>` | false | undefined |
| `<cfoutput><script>Math.ma\|x(1)</script></cfoutput>` | false | undefined |
| `<cfscript>items.app\|end(x);</cfscript>` | false | member `append` |
| `items . app\|end(x);` | true | member `append` |
| `x = "array\|Len(a)";` | true | undefined |
| `x = "#array\|Len(a)#";` | true | function `arrayLen` |
| `// array\|Len(a)` | true | undefined |
| `<!--- array\|Len(a) --->` | false | undefined |
| `<!--- a <!--- b ---> array\|Len(a) --->` | false | undefined (Review Focus 3) |
| `<cfque\|ry name="q">` | false | tag `cfquery` |
| `</cfque\|ry>` | false | tag `cfquery` |
| `<cfquery data\|source="x">` | false | attribute `cfquery`/`datasource` |
| `que\|ry name="q" { }` | true | tag `cfquery` |
| `query name="q" data\|source="x";` | true | attribute `cfquery`/`datasource` |
| `thr\|ow "msg";` | true | tag `cfthrow` |
| `thr\|ow(message="x");` | true | function `throw` |
| `compo\|nent extends="base" {` | true | tag `cfcomponent` |
| `brea\|k;` / `retu\|rn;` / `els\|e {` (three cases) | true | undefined |
| `x\| = 1;` | true | undefined |
| `<cfoutput>color: #fff; ##x# len\|(a)</cfoutput>` | false | undefined, no throw (Review Focus 1) |
| `<cfset x = arrayLen\|(` (end of text) | false | function `arrayLen` (Review Focus 2) |
| `x = "unterminated; arr\|ayLen(a)` | true | undefined, no throw (Review Focus 2) |
| `<!--- open arrayLen(a) <cfset y = le\|n(b)>` | false | undefined, no throw (Review Focus 2) |

  Plus `test("definedFunctions finds script and tag functions")`: text with `function append(` and `<cffunction name="Len">` → set contains `"append"` and `"len"`.

- [ ] **Step 2: Run** `pnpm run test:vscode` — Expected: FAIL for `CfmlSymbols`.

- [ ] **Step 3: Implement** `resolveSymbol`, `definedFunctions` and `SCRIPT_KEYWORDS` in `src/docs/cfmlSymbols.ts` as described above. Keep it a single forward pass (no regex over the whole text per state).

- [ ] **Step 4: Run** `pnpm run test:vscode` — Expected: PASS.

- [ ] **Step 5: Commit** after `pnpm run check`: `git commit -m "feat(docs): resolve the cfml function, tag or attribute at a position"`.

---

### Task 4: Hover provider

**Files:**
- Create: `src/docs/hoverMarkdown.ts`, `src/docs/LuceeDocsHoverProvider.ts`
- Modify: `src/cfmlMain.ts` (new `activateDocs`)
- Test: `src/test/LuceeDocsHover.test.ts`

**Interfaces:**
- Consumes: `LuceeDocs` (Task 2), `targetLuceeVersion`, `isOlder`, `displayVersion` (Task 2), `resolveSymbol`, `definedFunctions` (Task 3).
- Produces:

```ts
// src/docs/LuceeDocsHoverProvider.ts
export interface DocsMatch { symbol: DocSymbol; entries: DocEntry[]; param?: DocParam }
/** The docs for the word at offset, or undefined. Drops names defined in the document and names the docs don't know. */
export function findDocs(docs: LuceeDocs, text: string, offset: number, scriptOnly: boolean): DocsMatch | undefined;
/** document.languageId === "cfscript" or the text has no "<cf" (case-insensitive), as ScriptContext decides. */
export function isScriptOnly(document: vscode.TextDocument): boolean;
export class LuceeDocsHoverProvider implements vscode.HoverProvider {
    /** target: the document's target Lucee version, undefined for latest. */
    constructor(docs: () => Promise<LuceeDocs | undefined>, target: (document: vscode.TextDocument) => string | undefined);
}
/** Caches targetLuceeVersion per workspace folder; clear() on server.json changes. */
export class TargetVersions { get(document: vscode.TextDocument): string | undefined; clear(): void; }

// src/docs/hoverMarkdown.ts
export function entryMarkdown(entry: DocEntry, target: string | undefined): vscode.MarkdownString;
export function attributeMarkdown(tag: DocEntry, param: DocParam, target: string | undefined): vscode.MarkdownString;
```

`entryMarkdown`: the top warning (Global Constraints copy, using `displayVersion`) when `target` and `entry.since` and `isOlder(target, entry.since)`; the syntax in a ```` ```cfml ```` block; the description; `Introduced in Lucee <since>` when `since`; parameters or attributes as a list (name, type, required/optional, default, aliases, description, `needs Lucee <since>` when that parameter is newer than `target`); `**Returns:** <type>` for functions; `[Lucee documentation](<url>)`. A member hover joins one `entryMarkdown` per entry, separated by `---`. `attributeMarkdown` shows the tag name, that attribute only, its note at the top when newer, and the link.

- [ ] **Step 1: Write the failing tests** (`openCfml` from `src/test/helpers.ts` for documents; call `provideHover` directly with a `LuceeDocs` built from a small `DocsFile`, and a `target` function returning a fixed value):
  - `test("hover on a function shows syntax, description, parameters, returns and the link")`: markdown contains the syntax, `**Returns:**` and `[Lucee documentation](https://docs.lucee.org/`.
  - `test("member hover lists every matching built-in")`: `items.append(x)` → markdown contains both `arrayAppend` and `structAppend`, and `---`.
  - `test("tag and attribute hovers")`: `<cfquery datasource="x">` on `cfquery` contains the tag syntax; on `datasource` contains `datasource` and not other attributes' names.
  - `test("warns at the top when the function is newer than server.json's version")`: entry `since: "7.0.2.94"`, target `"6.2"` → markdown starts with `Needs Lucee 7.0.2. This project uses Lucee 6.2 (server.json).`
  - `test("no warning for latest Lucee or a newer target")`: target `undefined` and `"7.1"` → no `Needs Lucee`; `Introduced in Lucee 7.0.2` still present.
  - `test("a newer optional parameter is noted next to it, not at the top")`: param `since: "7.0.0.1"`, target `"6.2"` → contains `needs Lucee 7.0.0`, does not start with `Needs Lucee`.
  - `test("no hover for a function defined in the document")`: `function len() {} len|();` → `undefined`.
  - `test("no hover for unknown names")`: `myThing|();` → `undefined`.
  - `test("hover works in an untitled document with the real target lookup")` (Review Focus 5): `new TargetVersions()` with an untitled document → `get()` returns `undefined`, and the hover is shown without a warning.

- [ ] **Step 2: Run** `pnpm run test:vscode` — Expected: FAIL.

- [ ] **Step 3: Implement** the two modules. `TargetVersions.get` uses `vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath`, caching per path. The hover's range is the symbol's `start`/`end`.

- [ ] **Step 4: Register** in `src/cfmlMain.ts`: `activateDocs(context)` creates one lazily loaded `LuceeDocs` promise, a `TargetVersions`, the hover provider for `CFML_LANGUAGES`, and a `vscode.workspace.createFileSystemWatcher("**/server.json")` whose change/create/delete events call `TargetVersions.clear()`; push all to `context.subscriptions`. Call it from `activate`, independent of `cfml.snippets.enabled`.

- [ ] **Step 5: Run** `pnpm run test:vscode` — Expected: PASS.

- [ ] **Step 6: Commit** after `pnpm run check`: `git commit -m "feat(docs): show lucee documentation on hover (#12)"`.

---

### Task 5: "CFML: Open Lucee Documentation" command

**Files:**
- Create: `src/docs/openDocsCommand.ts`
- Modify: `src/cfmlMain.ts` (`activateDocs` registers it), `package.json` (`contributes.commands`, `contributes.menus["editor/context"]`)
- Test: `src/test/OpenDocsCommand.test.ts`

**Interfaces:**
- Consumes: `findDocs`, `isScriptOnly` (Task 4); `LuceeDocs.all()` (Task 2); `DocBoxUi` and `windowUi` from `src/docbox/DocBoxCommands.ts`; `FakeUi` in tests.
- Produces:

```ts
export type DocsUi = Pick<DocBoxUi, "pick" | "openExternal">;
/** Opens the page for the word at the cursor; a quick pick for several matches or none. */
export async function openLuceeDocs(editor: vscode.TextEditor | undefined, docs: LuceeDocs | undefined, ui: DocsUi): Promise<void>;
```

Rules: one entry (function, tag, or the tag of an attribute) → `openExternal(url)`; several member matches → pick among them (label = function name, description = member type); no match or no editor → pick among `docs.all()` (label = name, description = `function` or `tag`), placeholder `Open Lucee documentation for…`; dismissing a pick opens nothing; `docs` undefined → nothing.

- [ ] **Step 1: Write the failing tests** (`showCfml` from helpers, `FakeUi`):
  - `test("opens the function's page")`: `<cfset arrayL|en(x)>` → `ui.opened` deep-equals `[<arrayLen url>]`, no pick offered.
  - `test("an attribute opens its tag's page")`.
  - `test("several member functions: picks one")`: `items.app|end(x)` with `ui.picks = ["structAppend"]` → opened the `structAppend` url; offered labels deep-equal `["arrayAppend", "structAppend"]`.
  - `test("nothing at the cursor: picks from all docs")`: `<p>hel|lo</p>` → offered items count equals `docs.all().length`.
  - `test("dismissing the pick opens nothing")`: `ui.picks = [undefined]` → `ui.opened` is empty.

- [ ] **Step 2: Run** `pnpm run test:vscode` — Expected: FAIL.

- [ ] **Step 3: Implement** `openLuceeDocs`; register `cfml.docs.open` in `activateDocs` with `windowUi` and the shared `LuceeDocs` promise; in `package.json` add the command (`"category": "CFML"`, `"title": "Open Lucee Documentation"`) and an `editor/context` entry with `"when": "editorLangId == cfml || editorLangId == cfscript"` and `"group": "navigation"`. No key binding.

- [ ] **Step 4: Run** `pnpm run test:vscode` — Expected: PASS.

- [ ] **Step 5: Commit** after `pnpm run check`: `git commit -m "feat(docs): add the open lucee documentation command"`.

---

### Task 6: User documentation and final verification

**Files:**
- Modify: `README.md`, `CHANGELOG.md`

- [ ] **Step 1: README** (user-facing): a "Documentation on hover" section — what hover shows, the version warning and that the version comes from `app.cfengine` in `server.json` (latest Lucee otherwise), and the `CFML: Open Lucee Documentation` command in the context menu.

- [ ] **Step 2: CHANGELOG**: under the unreleased version, "Added": hover documentation for Lucee functions, member functions, tags and attributes (#12), and the `CFML: Open Lucee Documentation` command.

- [ ] **Step 3: Verify.** `pnpm run check` and `pnpm test` — Expected: all pass. Then `pnpm run package` and confirm the `.vsix` lists `resources/docs/lucee.json` (`unzip -l coldfusion-*.vsix | grep lucee.json`).

- [ ] **Step 4: Manual check** in an Extension Development Host: hover `arrayAppend(` in a `.cfm` `<cfset>`, `items.append(` in a `.cfc`, `<cfquery datasource=`; run the command from the context menu.

- [ ] **Step 5: Commit**: `git commit -m "docs: describe hover documentation and the open docs command"`.
