# Deprecations in the Lucee Docs Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record deprecated functions, tags and attributes in `resources/docs/lucee.json` and show them in the hover.

**Architecture:** A pure `deprecation(description)` in `scripts/lucee-docs.mts` feeds `docEntry`/`docParam`; `hoverMarkdown.ts` renders the new fields.

**Tech Stack:** Node `node:test` for `scripts/`, mocha `tdd` VS Code tests for `src/`.

**Spec:** `docs/superpowers/specs/2026-12-19-docs-deprecations-design.md`

## Global Constraints

- Hover copy: `**Deprecated:** <sentence>` for entries and attribute hovers; ` _(deprecated)_` after a parameter in a list.
- `lucee.json` is generated only by `pnpm run sync:lucee-docs`; sync tests pass temporary `--out`, `--grammar` and `--docs-out`.
- Conventional Commits; name the docs date and SHA-1 in the commit that regenerates `lucee.json`.

## Review Focus

1. Replacement functions that mention the old name (`argon2Hash`: "Use this instead of the deprecated GenerateArgon2Hash()") must not be marked. Task 1 test.
2. Value-level notes (`hash.algorithm` "CFMX_COMPAT: Deprecated.", `cfhttp.compression` "none (deprecated)", `cfapplication.regex` "**deprecated**: Lucee 9", `cflog.type` "Use of deprecated APIs") must not be marked. Task 1 test.
3. A sentence split on `;` (`decrementValue`: "this function is deprecated, use instead the -- operator;Decrements …") keeps only the deprecation part. Task 1 test.

---

### Task 1: Extract deprecations in the sync

**Files:** `src/docs/docsFile.ts` (fields), `scripts/lucee-docs.mts`, `scripts/lucee-docs.test.mts`, regenerate `resources/docs/lucee.json`.

**Interfaces:** `export function deprecation(description: string | undefined): { deprecated: string; deprecatedSince?: string } | undefined`. `DocEntry` and `DocParam` gain `deprecated?: string` and `deprecatedSince?: string`.

- [ ] **Step 1: Failing tests** `describe("deprecation")`: one `test` per phrasing — `"this function is deprecated, use instead ListCompact"` → `deprecated === "this function is deprecated, use instead ListCompact"`; `"Deprecated: renamed to Argon2Verify() for consistency."` → that sentence; `"This tag has been deprecated and is non-functional."`; `"This attribute has been deprecated, use instead the attribute \"multipart\"."`; `"**Deprecated** since Lucee 7.1.3 ([LDEV-6919](…)). Use …"` → `deprecatedSince === "7.1.3"`; `"… operates identically to \"S3AddACL\", making it deprecated. The updated …"` → the `making it deprecated` sentence; `"this function is deprecated, use instead the -- operator;Decrements the current number"` → stops at `;`. Negatives (Review Focus 1-2) → `undefined`. And `buildDocsFile` copies the fields onto an entry and a parameter.
- [ ] **Step 2: Run** `node --test scripts/lucee-docs.test.mts` — FAIL.
- [ ] **Step 3: Implement** `deprecation` and use it in `docEntry`/`docParam`.
- [ ] **Step 4: Run** `pnpm run test:unit` — PASS.
- [ ] **Step 5: Regenerate** `node scripts/sync-lucee-docs.mts --only docs`; check the deprecated counts against the description matches (about 36 entries, 28 parameters); only `lucee.json` changes.
- [ ] **Step 6: Commit** `feat(docs): record deprecated functions, tags and attributes`, body naming the docs date and SHA-1.

### Task 2: Show deprecations in the hover

**Files:** `src/docs/hoverMarkdown.ts`, `src/test/LuceeDocsHover.test.ts`.

- [ ] **Step 1: Failing tests:** `test("a deprecated function says so near the top")` (contains `**Deprecated:** this function is deprecated, use instead ListCompact`); `test("a deprecated parameter is marked in the list")` (contains `` `dbName` `` line ending `_(deprecated)_`); `test("an attribute hover on a deprecated attribute starts with the deprecation")`.
- [ ] **Step 2: Run** `pnpm run test:vscode` — FAIL.
- [ ] **Step 3: Implement** in `entryMarkdown`, `paramLine` and `attributeMarkdown`.
- [ ] **Step 4: Run** `pnpm run test:vscode` — PASS.
- [ ] **Step 5: Docs** (README, CHANGELOG, CONTRIBUTING, roadmap) and commit `feat(docs): show deprecations in the hover`.
