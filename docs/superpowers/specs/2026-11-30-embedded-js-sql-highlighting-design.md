# Embedded JavaScript and SQL highlighting — design

Date: 2026-11-30. Status: approved.

## Intent

Code inside CFML files should be colored like the same code in its own file. `<script>` blocks should get current JavaScript highlighting, the same as a `.js` file, and SQL should be colored by VS Code's SQL grammar. The goal is a consistent look across `.cfm` and `.cfc` files. Today `<script>` uses a 2017 copy of a JavaScript grammar that miscolors modern syntax (`async`, template literals, `=>`), and SQL uses an old built-in copy.

## Goals

- `<script>` blocks use VS Code's built-in JavaScript grammar (`source.js`).
- `<cfquery>` bodies use VS Code's built-in SQL grammar (`source.sql`).
- SQL inside CFScript strings (`queryExecute("…")` and the other places that use the old SQL copy today) also uses `source.sql`, so SQL looks the same everywhere.
- CFML inside these blocks keeps its CFML coloring:
  - CFML tags (`<cfif>`, `<cfqueryparam>`, `<cfoutput>`, …) in `<script>` and `<cfquery>`, at any depth, for example inside a JavaScript function body.
  - `#expressions#` in `<cfquery>`, including inside SQL strings (`'#form.name#'`). SQL comments stay plain comments.
  - `#expressions#` in `<script>` **only inside `<cfoutput>`**, including inside JavaScript strings and template literals, as the current grammar does.
- The old embedded copies (`source-js`, `source-js-cfoutput`, `source-sql` and its sub-rules) are deleted once nothing references them.

## Non-goals

- TypeScript in `<script>`. It isn't used in CFML pages.
- Formatting.
- The `embeddedLanguages` mapping in `package.json`, which makes VS Code treat these regions as JavaScript or SQL for language features. It doesn't affect coloring.
- Changes to the CFScript grammar (`<cfscript>`), `<style>`/CSS, or the generated CFML tag-name rule.

## Anti-goals

These would count as failures even if the highlighting technically works:

- **Coloring `#` as CFML in `<script>` outside `<cfoutput>`.** That would break the coloring of common JavaScript such as `$("#main")`.
- **A block that never ends.** No `<script>`, `<cfquery>` or attribute string may "run away" and color the rest of the file wrongly. The first spike did this: `#` inside `<cfqueryparam value="#url.id#">` was matched twice, and the string never closed.
- **Regressions** in coloring outside these blocks, including the existing `ScriptContext` fixtures.

## Constraints

- **Built-in grammars:** coloring depends on VS Code's built-in `javascript` and `sql` extensions, which ship with every install (engine `^1.146.0`). If a user disables them, those blocks lose their JavaScript/SQL coloring but nothing breaks.
- **Grammar format:** `syntaxes/cfml.tmLanguage` is plist XML maintained by hand. Edits should be targeted, so the diff stays reviewable. Don't re-serialize the whole file.
- **Tag sync:** `pnpm run sync:cfdocs` must still find exactly one tag-name rule (a unit test checks this).
- **Audit:** `pnpm audit` must stay clean after adding any dev dependency.

## Approaches

- **A. Include VS Code's grammars and inject the CFML parts (chosen).** `<script>` and `<cfquery>` include `source.js` / `source.sql`. Grammar `injections` add CFML tags, `#…#` and CFML-aware SQL strings inside those regions. JavaScript stays current with VS Code, and the old copies are deleted. A spike against VS Code 1.148's real grammars confirmed it works, including at depth.
- **B. Copy current VS Code grammars into ours and weave CFML in by hand.** Rejected: the copy is very large and starts going stale immediately, which is how `<script>` got stuck in 2017.
- **C. Include VS Code's grammars without injections.** Rejected: it loses the coloring of `<cfqueryparam>` and `#url.id#` inside queries.

## Design

**Grammar (`syntaxes/cfml.tmLanguage`):**

1. **`<script>`:** in the `<script>` rules in `text-html-cfml` and `text-html-cfml-cfoutput`, the content region (between `>` and `</script`) includes `#cfml-tags` then `source.js`, in place of `#source-js` / `#source-js-cfoutput`. Give the content regions distinct scopes so injections can tell them apart: `meta.embedded.block.js.cfml`, plus one marking the `<cfoutput>` case. Keep the existing begin/end patterns and the outer `source.js.embedded.html` name.
2. **`<cfquery>`:** the body includes `source.sql` in place of `#source-sql`. The `meta.scope.cfquery.cfml` scope stays.
3. **CFScript SQL strings:** the rules that include `#source-sql` inside CFScript strings include `source.sql` instead.
4. **Injections:** a top-level `injections` dictionary, with `L:` (left) priority so the CFML rules win over the embedded grammar at the same position:
   - **JavaScript, all `<script>`:** CFML tags, excluding CFML tags' own strings and comments.
   - **JavaScript, `<cfoutput>` only:** `#hash-delimiters`, also inside JavaScript strings.
   - **SQL, `<cfquery>` and CFScript SQL strings:** CFML tags, `#hash-delimiters`, and CFML-aware SQL string rules for `'…'` and `"…"`. These keep the `string.quoted.*.sql` names, so themes color them as SQL strings, and allow `''` escapes and `#…#` inside. Exclude `meta.tag.cfml`, existing strings and comments, which avoids the double-`#` bug from the spike.
5. **Clean-up:** delete repository rules that are no longer referenced.

**Tests:** add tokenization tests that run the real grammar with `vscode-textmate` + `vscode-oniguruma` (dev dependencies), together with VS Code's built-in `source.js` / `source.sql` grammars. Each test checks the scopes of specific tokens in small CFML samples:
- **Modern JavaScript:** `async`, template literals, `=>`.
- **CFML inside script:** `<cfif>` nested in a function body. `#x#` is CFML inside `<cfoutput>`, and plain JavaScript outside it (the `$("#main")` case).
- **CFML inside queries:** `<cfqueryparam value="#url.id#">` closes properly. `'#form.n#'` has CFML inside a SQL string. A `#` inside a `--` comment stays a comment.
- **CFScript strings:** `queryExecute` strings use `source.sql`.
- **Containment:** text after each block is colored as normal again (nothing runs away).
- **Regressions:** the existing CFScript and markup samples tokenize as before.

**Docs:** a CHANGELOG 1.1.0 entry under Changed. A README features line saying `<script>` uses VS Code's JavaScript highlighting and SQL uses VS Code's SQL highlighting. A CONTRIBUTING note on how the grammar embeds VS Code's grammars and where the injections live.

## Left to the builder

- Where the tokenization tests get VS Code's built-in grammars. The options are the VS Code that `pnpm run test:vscode` downloads into `.vscode-test/`, or a test-time download through `@vscode/test-electron`. Either way, tests must fail clearly rather than pass silently if the grammars aren't found.
- The exact injection scope selectors and content scope names, as long as the goals and anti-goals hold.
- Whether the tests are `node:test` unit tests under `scripts/` or a separate test file and script.
