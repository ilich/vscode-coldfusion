# Snippets that follow the target Lucee version — design

Date: 2026-12-19. Status: approved.

Closes the Phase 1 roadmap item "Target Lucee version": snippets should match the Lucee version you deploy to, as hover documentation already does.

## Intent

A function added in a newer Lucee than the project runs on shouldn't be suggested as if it were usable. The project's version comes from `app.cfengine` in the workspace folder's `server.json`; without one, the latest Lucee is assumed and nothing changes.

## Goals

- Function and tag snippets whose introduced-in version is newer than the project's Lucee version stay in the suggestion list, marked:
  - `needs Lucee <version>` to the right of the name (the completion label's description);
  - sorted below the snippets the project can use when they match equally well. VS Code compares `sortText` only when both items have one, and drops a `sortText` equal to the label, so every item the provider returns gets its own sort key;
  - their documentation starts with the hover's warning: `Needs Lucee <since>. This project uses Lucee <target> (server.json).`
- Versions are shown as in the hover: three parts, or the full version when three parts wouldn't be newer than the target.
- Works whether `cfml.docs.hover.enabled` is on or off. `server.json` changes apply right away (the hover's watcher clears the cache).

## Non-goals

- Hiding newer snippets (the user chose to keep them, with a warning), or a setting to choose.
- Parameter-level warnings: snippets insert only required parameters, and no required parameter is newer than its function.
- Deprecation data (the Lucee docs export has none).

## Anti-goals

- A warning without a `server.json` version, or on the multi-tag snippets that have no docs entry.
- Slower suggestions: the docs file is already loaded once and indexed by name.

## Approaches

- **Look up versions when suggestions are built (chosen).** The snippet provider reads introduced-in versions from `resources/docs/lucee.json` through the hover's `LuceeDocs`. One source for hover and snippets; the sync and the snippet files don't change.
- **Write `since` into the snippet files.** Regenerates about 1,000 snippets and keeps two copies of the same data in step.
- **Hide newer snippets.** Rejected by the user: a function that silently isn't there is confusing when you're about to upgrade or `server.json` is stale.

## Design

- `src/cfmlMain.ts` creates the lazily loaded `LuceeDocs` and the `TargetVersions` cache once and shares them between the hover, the docs command and the snippet provider. The `server.json` watcher is registered whether snippets or hover are on.
- `CfmlSnippetsCompletionProvider` takes the docs loader and a target-version function (both optional, so it still works alone). For each snippet it looks up `docs.function(prefix)` or `docs.tag(prefix)`; when `isOlder(target, since)`, it marks the item as above.
- `src/docs/hoverMarkdown.ts` exports the warning text so hover and snippets use the same words and version display.

## Tests

VS Code tests in `src/test/CfmlSnippetsCompletionProvider.test.ts` with a small `DocsFile`: a 7.0 function on a 6.2 project is marked, warned and sorted below its usable neighbours, and every item has its own sort key; latest Lucee and a newer target mark nothing; a multi-tag snippet is never marked; word-based suggestions still skip snippet names.

## Docs

README "Using snippets", CHANGELOG (Unreleased, Added), roadmap ("Target Lucee version" ticked, "Supported Lucee versions" corrected).
