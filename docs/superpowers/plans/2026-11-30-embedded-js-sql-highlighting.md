# Embedded JavaScript and SQL Highlighting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Color `<script>` with VS Code's built-in JavaScript grammar, and `<cfquery>` plus CFScript SQL strings with VS Code's built-in SQL grammar. CFML inside those blocks keeps its CFML coloring.

**Architecture:** `syntaxes/cfml.tmLanguage` replaces its embedded 2017 copies (`#source-js`, `#source-js-cfoutput`, `#source-sql`) with includes of the external grammars `source.js` and `source.sql`. A top-level `injections` dictionary (left priority) adds CFML tags, `#…#` and CFML-aware SQL strings inside those regions. Tokenization tests run the real grammar with `vscode-textmate`, against the built-in grammars of the VS Code that `@vscode/test-electron` downloads.

**Tech Stack:**
- TextMate grammar (plist XML)
- `vscode-textmate` ^9.3.2 and `vscode-oniguruma` ^2.0.1 (dev dependencies)
- `@vscode/test-electron` (already installed)
- `node:test` with Node 24's type stripping (`.mts`)

**Spec:** `docs/superpowers/specs/2026-11-30-embedded-js-sql-highlighting-design.md`

## Global Constraints

- No TypeScript highlighting, no formatting, no `embeddedLanguages` in `package.json`. Don't change the `<cfscript>` grammar, `<style>`/CSS, or the generated tag-name rule `(cfabort|…)[$\w]*`.
- Edit `syntaxes/cfml.tmLanguage` with targeted text edits. Never re-serialize the whole file (no `plistlib.dump` over it). After every edit, `plutil -lint syntaxes/cfml.tmLanguage` must print `OK`.
- `#…#` is CFML in `<script>` **only inside `<cfoutput>`**. In `<cfquery>` it's always CFML.
- No block or string may run away: text after `</script>`, `</cfquery>` or a closing quote must tokenize as it did before.
- `pnpm audit` must report `No known vulnerabilities found`. `pnpm run check` and `pnpm test` must pass.
- Commit messages use Conventional Commits. The `.githooks/commit-msg` hook enforces it. Never use `--no-verify`.
- Scripts are `.mts` with erasable syntax only, use `import type` for types, and use `.mts` extensions in relative imports (`scripts/tsconfig.json`).

## Review Focus

1. **jQuery-style `#` outside `<cfoutput>`:** `$("#main").hide()` in a `<script>` that isn't in `<cfoutput>` must stay plain JavaScript, and the line after it must be normal. *Pinned in Task 2.*
2. **A `#` inside a CFML attribute in a query:** `<cfqueryparam value="#url.id#">` must close its string and tag, so the SQL after it stays SQL (this was the spike's double-`#` bug). *Pinned in Task 3.*
3. **Closing quotes of CFScript SQL strings:** `queryExecute("SELECT * FROM t WHERE n = '#x#'")` must end at its closing `"`, and the following `;` must be CFScript again. *Pinned in Task 3.*
4. **`</script>` inside a JavaScript string:** in `var s = "</script>";`, the block ends at `</script`, as browsers and the current grammar do. The next line must be markup. *Pinned in Task 2.*
5. **A literal `#` in SQL comments and in `##` escapes:** `-- total #x#` stays a comment, and `'##'` in a query stays a SQL string. *Pinned in Task 3.*

---

### Task 0: Commit the pending 1.1.0 work

The working tree holds the uncommitted 1.1.0 changes (theme removal, version 1.1.0, README rewrite, released CHANGELOG, block-comment tests, the design doc). Commit them first, so the feature commits contain only feature changes.

**Files:** everything `git status` shows as changed, except `docs/superpowers/plans/` (this plan; Task 4 commits it).

- [ ] **Step 1:** Commit the themes removal: `themes/`, `package.json` (only the `categories` and `contributes.themes` change, not `version`), `.oxfmtrc.json`, and the theme lines in `CONTRIBUTING.md`. Message: `feat!: drop the CFML Light and CFML Dark themes`, with the footer `BREAKING CHANGE: the CFML Light and CFML Dark color themes were removed; any theme works, see the README for coloring CFML tags.` Split `package.json` by temporarily reverting `version` before staging, then restoring it.
- [ ] **Step 2:** Commit `src/test/CommentCommands.test.ts`. Message: `test: cover removing block comments`.
- [ ] **Step 3:** Commit `README.md`, the `CHANGELOG.md` content changes and `docs/superpowers/specs/`. Message: `docs: rewrite readme for 1.1.0`.
- [ ] **Step 4:** Commit `package.json` `version` `1.1.0`, the CHANGELOG heading `## v1.1.0 - 2026-11-30`, and the CONTRIBUTING release-step edit. Message: `chore(release): 1.1.0`.
- [ ] **Step 5:** Verify. `git status --short` shows only `docs/superpowers/plans/`, and `pnpm exec commitlint --from HEAD~4 --to HEAD` passes.

---

### Task 1: Grammar tokenization harness and regression baseline

**Files:**
- Create: `scripts/grammar-harness.mts`
- Create: `scripts/grammar.test.mts`
- Modify: `package.json` (devDependencies `vscode-textmate` ^9.3.2, `vscode-oniguruma` ^2.0.1, via `pnpm add -D`)

**Interfaces:**
- Produces, in `scripts/grammar-harness.mts`:
  - `export interface Token { text: string; scopes: string[] }`
  - `export async function tokenize(source: string): Promise<Token[][]>`: one array per line, with tokens in order. Tokens that are only whitespace are dropped, and `text` is trimmed.
  - `export function token(lines: Token[][], line: number, text: string, nth?: number): Token`: the `nth` (0-based, default 0) token on `line` whose `text` equals `text`. If none matches, it throws an `Error` that lists every token on that line as `text → last scope`.
  - `export function hasScope(t: Token, scope: string): boolean`: true when some scope equals `scope` or starts with `scope + "."`.

- [ ] **Step 1: Write the baseline tests** in `scripts/grammar.test.mts` (`describe("CFML grammar baseline")`), using this fixture:

  ```
  <cfset x = 1>
  <cfscript>
  var total = arrayReduce(items, function(a, b) { return a + b; }, 0);
  if (x eq 1) { writeOutput("#x#"); }
  </cfscript>
  <div class="box">text</div>
  ```

  The assertions:
  - **`<cfset>` line:** line 0 `cfset` has `entity.name.tag.cfml`.
  - **CFScript, line 2:** `var` has `storage.type.cfml`, and `arrayReduce` has `support.function.cfml`.
  - **CFScript, line 3:** `eq` has `keyword.operator.decision.cfml`, and the first `#` has `constant.character.hash.cfml`.
  - **Markup after the block:** line 5 `div` has `entity.name.tag`, and doesn't have `source.cfml.script`.

- [ ] **Step 2: Run** `node --test scripts/grammar.test.mts`. Expected: FAIL, because `grammar-harness.mts` doesn't exist.
- [ ] **Step 3: Implement `scripts/grammar-harness.mts`.**
  - **Get VS Code:** `const exe = await downloadAndUnzipVSCode()` from `@vscode/test-electron`. It caches in `.vscode-test/`, like `pnpm run test:vscode`.
  - **App directory:** on `darwin` it's `path.join(path.dirname(exe), "..", "Resources", "app")`. On other platforms it's `path.join(path.dirname(exe), "resources", "app")`.
  - **Grammar map:** build `scopeName → absolute path` from every `extensions/*/package.json` `contributes.grammars`. Add `text.html.cfm → <repo>/syntaxes/cfml.tmLanguage`.
  - **Missing grammars:** throw `Error("VS Code built-in grammar <scope> not found under <dir>")` if `source.js` or `source.sql` is missing.
  - **Engine:** load `vscode-oniguruma` with `node_modules/vscode-oniguruma/release/onig.wasm`, then a `vscode-textmate` `Registry`. Use `parseRawGrammar` for both plist and JSON grammars, and cache the loaded `text.html.cfm` grammar across calls.
- [ ] **Step 4: Run** `node --test scripts/grammar.test.mts`. Expected: PASS, 4 tests. Then `pnpm run typecheck:scripts && pnpm run lint`. Expected: no errors.
- [ ] **Step 5: Commit** `package.json`, `pnpm-lock.yaml`, and the two new files. Message: `test(grammar): add tokenization harness and baseline tests`. Run `pnpm audit` first; it must report no vulnerabilities.

---

### Task 2: `<script>` uses VS Code's JavaScript grammar

**Files:**
- Modify: `syntaxes/cfml.tmLanguage`:
  - the `<script>` content region in `text-html-cfml` (the `<array>` that includes `#source-js`, near line 10978)
  - the matching region in `text-html-cfml-cfoutput` (includes `#source-js-cfoutput`, near line 11517)
  - a new top-level `<key>injections</key>` dictionary
  - deleting the `source-js` (near line 8360) and `source-js-cfoutput` (near line 9069) repository entries
- Test: `scripts/grammar.test.mts`

**Interfaces:**
- Consumes: `tokenize`, `token`, `hasScope` from Task 1.
- Produces:
  - content scopes `meta.embedded.block.js.cfml` (any `<script>`) and `meta.embedded.block.js.cfoutput.cfml` (a `<script>` inside `<cfoutput>`)
  - injection keys `L:meta.embedded.block.js.cfml - meta.tag.cfml - string.quoted.double.cfml - string.quoted.single.cfml - comment`, `L:meta.embedded.block.js.cfoutput.cfml - meta.tag.cfml - string.quoted.double.cfml - string.quoted.single.cfml - comment` and `L:meta.embedded.block.js.cfoutput.cfml string - meta.tag.cfml - string.quoted.double.cfml - string.quoted.single.cfml`

  Task 3 adds SQL keys to the same `injections` dictionary.

- [ ] **Step 1: Write the failing tests.** Add `describe("<script> uses VS Code's JavaScript grammar")`, using this fixture:

  ```
  <script>
  const total = items.reduce((a, b) => a + b, 0);
  class Cart { async load() { return `n=${total}`; } }
  function f() { if (x) { <cfif y>log("y");</cfif> } }
  $("#main").hide();
  var s = "</script>";
  <p>after</p>
  <cfoutput>
  <script>
  var id = #url.id#; var t = `id=#url.id#`; var esc = "##";
  </script>
  </cfoutput>
  <p>end</p>
  ```

  The assertions:
  - **Modern JavaScript (lines 1–2):** `=>` has `storage.type.function.arrow.js`, `async` has `storage.modifier.async.js`, and `n=` has `string.template.js`.
  - **CFML tags at depth (line 3):** both `cfif` tokens have `entity.name.tag.cfml`, and `log` has `source.js`.
  - **jQuery `#` outside `<cfoutput>` (line 4, Review Focus 1):** no token has `constant.character.hash.cfml`, and `hide` has `source.js`.
  - **`</script>` inside a string (lines 5–6, Review Focus 4):** line 6 `p` has `entity.name.tag` and doesn't have `source.js`.
  - **`#` inside `<cfoutput>` (line 9):** `url` (nth 0, and nth 1 inside the template literal) has `variable.language.scope.cfml`.
  - **`##` escape (line 9):** `##` doesn't have `constant.character.hash.cfml.start`.
  - **After the block (line 12):** `p` has `entity.name.tag` and doesn't have `source.js`.
- [ ] **Step 2: Run** `node --test scripts/grammar.test.mts`. Expected: the new tests FAIL (for example, `=>` lacks `storage.type.function.arrow.js`), and the baseline still passes.
- [ ] **Step 3: Edit the grammar.**
  - **Content regions:** in both `<script>` content regions (the `begin` `(?<!</(?:script|SCRIPT))(>)` dictionaries), add `contentName` with the scope from Interfaces. Replace the patterns array with `#cfml-tags` followed by `source.js`. Keep the existing `//` and `/* */` comment rules only if a test needs them; `source.js` covers comments.
  - **Injections:** add the `injections` dictionary before `<key>patterns</key>`. The any-`<script>` key includes `#cfml-tags`. The `<cfoutput>` key includes `#hash-delimiters`. JavaScript strings need `#hash-delimiters` too, so add a third key for `<cfoutput>` strings, `L:meta.embedded.block.js.cfoutput.cfml string - meta.tag.cfml - string.quoted.double.cfml - string.quoted.single.cfml`, which also includes `#hash-delimiters`.
  - **Clean-up:** delete the `source-js` and `source-js-cfoutput` repository entries. Confirm with `grep -c '#source-js' syntaxes/cfml.tmLanguage` (expected `0`) and `plutil -lint` (expected `OK`).
- [ ] **Step 4: Run** `node --test "scripts/**/*.test.mts"`. Expected: all PASS, including the cfdocs test "the repository grammar has exactly one tag-name rule". Then `pnpm run test:vscode`. Expected: 35 passing.
- [ ] **Step 5: Commit** the grammar and the tests. Message: `feat(grammar): color <script> with vs code's javascript grammar`.

---

### Task 3: `<cfquery>` and CFScript SQL strings use VS Code's SQL grammar

**Files:**
- Modify: `syntaxes/cfml.tmLanguage`:
  - the `#source-sql` includes in `cfquery` (near line 968), `source-cfml-script-sql-string` (near lines 4456 and 4499) and `source-cfml-script-string-quoted-{double,single}` (near lines 4770 and 4854)
  - the `injections` dictionary
  - deleting `source-sql`, `source-sql-comments`, `source-sql-regexps`, `source-sql-string_escape`, `source-sql-string_interpolation` and `source-sql-strings` (near lines 9778–10300)
- Test: `scripts/grammar.test.mts`

**Interfaces:**
- Consumes: Task 1's helpers, and Task 2's `injections` dictionary (append to it).
- Produces: injection keys for SQL regions. The region scopes already exist: `meta.scope.cfquery.cfml source.sql`, `meta.queryexecute.sql.cfml`, `meta.string.quoted.double.cfml source.sql` and `meta.string.quoted.single.cfml source.sql`.

- [ ] **Step 1: Write the failing tests.** Add `describe("SQL uses VS Code's SQL grammar")`, using this fixture:

  ```
  <cfquery name="q" datasource="ds">
  SELECT id FROM users WHERE id = <cfqueryparam value="#url.id#" cfsqltype="cf_sql_integer"> AND name = '#form.n#' -- total #x#
  <cfif y>AND active = 1</cfif> AND tag = '##'
  </cfquery>
  <p>after</p>
  <cfscript>
  q = queryExecute("SELECT * FROM t WHERE n = '#x#' AND id = #y#");
  r = "SELECT name FROM users";
  </cfscript>
  ```

  The assertions:
  - **SQL keywords:** line 1 `SELECT` has `keyword.other.DML.sql`, and `cfqueryparam` has `entity.name.tag.cfml`.
  - **Closed attribute string (Review Focus 2):** on line 1, `AND` (nth 0) has `keyword.other.DML.sql` and doesn't have `string`.
  - **CFML in a SQL string:** `form` has `variable.language.scope.cfml` and `string.quoted.single.sql`.
  - **`#` in a SQL comment (Review Focus 5):** the comment token containing `total` has `comment.line.double-dash.sql`, and no token after `--` on line 1 has `constant.character.hash.cfml`.
  - **CFML tags in a query (line 2):** `cfif` has `entity.name.tag.cfml`, and `active` has `source.sql`.
  - **`##` in a SQL string (line 2, Review Focus 5):** the token `##` has `string.quoted.single.sql`.
  - **After the block (line 4):** `p` has `entity.name.tag` and doesn't have `source.sql`.
  - **CFScript SQL strings (line 6):** `SELECT` has `source.sql`, and `x` and `y` have `variable.other.readwrite.cfml`.
  - **Closing quote (line 6, Review Focus 3):** the final `;` has `punctuation.terminator.statement.cfml` and doesn't have `source.sql`.
  - **Plain CFScript SQL string (line 7):** `SELECT` has `keyword.other.DML.sql`.
- [ ] **Step 2: Run** `node --test scripts/grammar.test.mts`. Expected: the new tests FAIL, because SQL scopes come from the old copy (for example, `form` lacks `string.quoted.single.sql`).
- [ ] **Step 3: Edit the grammar.**
  - **Includes:** replace each `#source-sql` include with `source.sql`.
  - **`<cfquery>` injection:** append `L:meta.scope.cfquery.cfml source.sql - meta.tag.cfml - string - comment`. Its patterns are `#cfml-tags`, `#hash-delimiters`, and two CFML-aware SQL string rules (single and double quotes). Each string rule:
    - begin/end is the quote character
    - its name is `string.quoted.{single,double}.sql`
    - its captures are `punctuation.definition.string.{begin,end}.sql`
    - its patterns are `{ match: "''" or '""', name: "constant.character.escape.sql" }` and `#hash-delimiters`
  - **CFScript SQL injection:** append `L:(meta.queryexecute.sql.cfml, meta.string.quoted.double.cfml, meta.string.quoted.single.cfml) source.sql - string - comment`. It includes `#source-cfml-script-hash-delimiters`, plus a CFML-aware SQL string rule for the *other* quote character only. Inside a double-quoted CFScript string, inject only the `'…'` rule, and the reverse. Use two keys if a single selector can't tell them apart. That way the injected rule can never consume the CFScript string's closing quote.
  - **Clean-up:** delete the six `source-sql*` repository entries. Confirm with `grep -c '#source-sql' syntaxes/cfml.tmLanguage` (expected `0`) and `plutil -lint` (expected `OK`).
- [ ] **Step 4: Run** `node --test "scripts/**/*.test.mts"`. Expected: all PASS. Then `pnpm run test:vscode`. Expected: 35 passing. Also run `pnpm run grammar`. Expected: `tag names are up to date`.
- [ ] **Step 5: Commit** the grammar and the tests. Message: `feat(grammar): color sql with vs code's sql grammar`.

---

### Task 4: Docs, packaging and release notes

**Files:**
- Modify: `.vscodeignore` (add `docs/**`)
- Modify: `CHANGELOG.md` (the `## v1.1.0 - 2026-11-30` → `### Changed` list)
- Modify: `README.md` (the Features list, first bullet)
- Modify: `CONTRIBUTING.md` (the "Tests" section, the `test:unit` row in "Scripts", and a new paragraph in "Project layout")
- Add: `docs/superpowers/plans/2026-11-30-embedded-js-sql-highlighting.md` (this plan)

- [ ] **Step 1: Packaging.** Add `docs/**` to `.vscodeignore`. Verify `pnpm exec vsce ls --no-dependencies | grep -c '^docs/'` prints `0`, and `pnpm run package` prints `DONE`.
- [ ] **Step 2: CHANGELOG.** Add to 1.1.0 → Changed: `- \`<script>\` blocks are colored with VS Code's built-in JavaScript grammar, so modern JavaScript (\`async\`, template literals, arrow functions) is highlighted correctly. SQL in \`<cfquery>\` and in CFScript strings such as \`queryExecute()\` uses VS Code's built-in SQL grammar. CFML tags and \`#expressions#\` inside them keep their CFML colors.`
- [ ] **Step 3: README.** Extend the first Features bullet. Say that `<script>` blocks use VS Code's JavaScript highlighting and SQL uses VS Code's SQL highlighting, and that CFML tags and `#expressions#` inside them stay highlighted as CFML.
- [ ] **Step 4: CONTRIBUTING.**
  - **Project layout:** state that `syntaxes/cfml.tmLanguage` includes VS Code's `source.js` and `source.sql`, and that its top-level `injections` add CFML inside them, with `#` in `<script>` only inside `<cfoutput>`.
  - **Tests:** document `scripts/grammar.test.mts`, which uses the cached VS Code download in `.vscode-test/` and downloads it on the first run.
  - **Scripts:** in the `test:unit` row, drop "doesn't need VS Code".
- [ ] **Step 5: Full verification.** `pnpm run check` prints nothing but success. `pnpm test` reports all unit tests passing and 35 VS Code tests passing. `pnpm audit` prints `No known vulnerabilities found`. `pnpm exec commitlint --from master --to HEAD` passes.
- [ ] **Step 6: Commit** the files above. Message: `docs: document embedded javascript and sql highlighting`.
