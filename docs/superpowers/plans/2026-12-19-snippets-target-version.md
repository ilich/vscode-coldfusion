# Snippets That Follow the Target Lucee Version Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mark function and tag snippets that are newer than the project's Lucee version (from `server.json`) with a label, a lower sort position and the hover's warning.

**Architecture:** The snippet provider gets the hover's lazily loaded `LuceeDocs` and a target-version function; `cfmlMain.ts` creates both once and shares them. The warning text moves into an exported helper in `hoverMarkdown.ts`.

**Tech Stack:** TypeScript 7 (`strict`), VS Code API `^1.146.0`, mocha `tdd` tests via `@vscode/test-cli`.

**Spec:** `docs/superpowers/specs/2026-12-19-snippets-target-version-design.md`

## Global Constraints

- Label description copy: `needs Lucee <version>`. Documentation warning copy: `Needs Lucee <since>. This project uses Lucee <target> (server.json).` (the hover's exact text).
- Version display: three parts, or the full version when three parts wouldn't be newer than the target (the hover's `neededVersion`).
- No new setting, no new data file, no change to the sync or `resources/snippets/*.json`.
- Works with `cfml.docs.hover.enabled` off.
- Conventional Commits; `pnpm run check` and `pnpm test` before the last commit.

## Review Focus

1. **Labels that become objects:** word-based suggestions dedupe by `item.label as string`; a `CompletionItemLabel` must not break that (a marked `arrayAppend`-style snippet name must still suppress the same word). Test in Task 1.
2. **Multi-tag snippets** (`cfif/cfelse`) have no docs entry: never marked, never throw. Test in Task 1.
3. **Docs file missing or failing to load:** snippets still appear, unmarked. Test in Task 1.

---

### Task 1: Mark newer snippets

**Files:**
- Modify: `src/docs/hoverMarkdown.ts` (export the warning)
- Modify: `src/editor/providers/CfmlSnippetsCompletionProvider.ts`
- Modify: `src/cfmlMain.ts` (share `LuceeDocs` and `TargetVersions`)
- Test: `src/test/CfmlSnippetsCompletionProvider.test.ts`

**Interfaces:**
- Produces (`hoverMarkdown.ts`): `export function versionWarning(since: string | undefined, target: string | undefined): string | undefined` — the warning sentence when `since` is newer than `target`, else `undefined`; `export function neededVersion(since: string, target: string | undefined): string`. The hover's `warning()` uses them, so its output is unchanged.
- Produces (provider): `constructor(docs: () => Promise<LuceeDocs | undefined> = async () => undefined, target: (document: vscode.TextDocument) => string | undefined = () => undefined)`.

- [ ] **Step 1: Write the failing tests** in a new `suite("target Lucee version")`. The provider uses the real snippet files, so the test's `LuceeDocs` gives real names versions: function `arrayAppend` with `since: "7.0.2.94"`, function `len` with no `since`, tag `cfquery` with `since: "7.0.0.1"`. Build the provider with that docs loader and a fixed target:
  - `test("a function newer than the target is marked, sorted after and warned")`: target `"6.2.1"` → the `arrayAppend` item's label deep-equals `{ label: "arrayAppend", description: "needs Lucee 7.0.2" }`; (superseded in review: every item gets a sort key, `"1"+name` usable and `"2"+name` newer, tested against `arrayEach` and a word item) its documentation starts with `Needs Lucee 7.0.2. This project uses Lucee 6.2.1 (server.json).`
  - `test("a newer tag is marked too")`: `cfquery` label description is `needs Lucee 7.0.0`.
  - `test("nothing is marked for latest Lucee or a newer target")`: targets `undefined` and `"7.1"` → the `arrayAppend` and `cfquery` labels are plain strings.
  - `test("multi-tag snippets are never marked")`: target `"5.0"` → the `cfif/cfelse` label is a plain string.
  - `test("snippets are unmarked when the docs don't load")`: docs loader resolves `undefined`, target `"6.2.1"` → `arrayAppend` label is a plain string.
  - `test("a marked snippet name still suppresses the same word")`: document text contains `arrayAppend`, target `"6.2.1"` → exactly one completion whose label text is `arrayAppend`.

- [ ] **Step 2: Run** `pnpm run test:vscode` — Expected: compile error or FAIL in the new suite.

- [ ] **Step 3: Implement.** Export `versionWarning`/`neededVersion` and use them in the hover. In the provider, await `docs()` once per call, compute `target(document)`, and for each snippet look up `docs.function(prefix) ?? docs.tag(prefix)` (functions first; tag snippets use `docs.tag`). When `versionWarning` returns text: `item.label = { label: prefix, description: \`needs Lucee ${neededVersion(since, target)}\` }`, `item.sortText = "~" + prefix`, documentation = warning + `\n\n` + snippet documentation. Dedupe words with a helper that reads `typeof label === "string" ? label : label.label`.

- [ ] **Step 4: Wire it in `cfmlMain.ts`:** create the `LuceeDocs` loader and `TargetVersions` (with the `server.json` watcher) once in `activate`, pass them to `activateSnippets` and `activateDocs`.

- [ ] **Step 5: Run** `pnpm run test:vscode` — Expected: PASS, existing snippet and hover tests unchanged.

- [ ] **Step 6: Commit** `feat(snippets): mark snippets newer than the project's lucee version`.

### Task 2: Docs

**Files:** `README.md` ("Using snippets"), `CHANGELOG.md` (Unreleased → Added), `docs/ROADMAP.md` (tick "Target Lucee version", drop its *Progress* note, fix "Supported Lucee versions", add the feature to "Not released yet").

- [ ] **Step 1:** Write the three updates.
- [ ] **Step 2: Run** `pnpm run check` and `pnpm test` — Expected: all pass.
- [ ] **Step 3: Commit** `docs: describe snippets that follow the target lucee version`.
