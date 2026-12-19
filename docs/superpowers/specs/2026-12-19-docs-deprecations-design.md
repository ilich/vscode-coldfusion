# Deprecations in the Lucee docs data — design

Date: 2026-12-19. Status: approved in conversation.

Closes the last Phase 1 roadmap item, "Lucee language data": record which functions, tags and attributes are deprecated, and show it in the hover.

## Intent

The Lucee docs export has no deprecation field, but its descriptions say so in a few fixed phrasings ("this function is deprecated, use QueryRowData instead", "Deprecated: renamed to Argon2Verify()", "This attribute has been deprecated and is non-functional", "**Deprecated** since Lucee 7.1.3 …"). Pulling those into `resources/docs/lucee.json` lets the hover warn now, and Phase 3 diagnostics use the same data later.

`Application.cfc` settings need no new data: they are the attributes of `cfapplication`, which the docs file already has, with introduced-in versions.

## Goals

- The sync adds to entries and parameters:
  - `deprecated`: the description's sentence that says so (trimmed);
  - `deprecatedSince`: the version when the sentence names one (`since Lucee 7.1.3`).
- Hover:
  - a deprecated function or tag shows `**Deprecated:** <sentence>` near the top;
  - a deprecated parameter gets ` _(deprecated)_` in the function's or tag's parameter list;
  - an attribute hover on a deprecated attribute shows the `**Deprecated:**` line at the top.

## Non-goals

- Snippets: unchanged (the user asked for the hover only).
- Diagnostics for deprecated code: Phase 3.
- Deprecated *values* of an attribute (`hash`'s `CFMX_COMPAT`, `cfhttp`'s `compression="none"`, `cfapplication`'s `regex="perl"`).

## Anti-goals

- Marking something that isn't deprecated: the replacements whose descriptions mention the old name ("Use this instead of the deprecated GenerateArgon2Hash()"), `cflog`'s `type` ("Use of deprecated APIs"), value-level notes.

## Approaches

- **Extract in the sync from the descriptions (chosen).** One place, tested against every current match, regenerated with the docs.
- **A hand-written list.** Accurate today, goes stale with every docs update.
- **Detect at hover time.** Repeats the work on every hover and keeps no data for Phase 3.

## Rules (builder's starting point, to be checked against every current match)

A description is deprecated when it:
- starts with `Deprecated` (optionally in `**…**`), or
- contains `this function|tag|attribute is|has been deprecated`, or
- contains `making it deprecated`.

`deprecatedSince` comes from `deprecated since Lucee <version>`.

## Tests

Unit tests in `scripts/lucee-docs.test.mts` for each phrasing and each anti-goal case; the regenerated file is checked against the counts in the sync output. VS Code hover tests for an entry, a parameter in a list, and an attribute hover.

## Docs

README hover section, CHANGELOG (Unreleased, Added), CONTRIBUTING (docs file fields), roadmap (item ticked, `Application.cfc` note).
