# Changelog
All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](http://keepachangelog.com/en/1.0.0/)
and this project adheres to [Semantic Versioning](http://semver.org/spec/v2.0.0.html).

## v1.3.0 - 2026-12-19
### Added
- Snippets follow the project's Lucee version. When `app.cfengine` in `server.json` names a Lucee version, a function or tag snippet added in a newer Lucee shows "needs Lucee X" next to its name, is listed below equally good matches your Lucee has, and its documentation starts with a warning. Without a version, the latest Lucee is assumed.
- Documentation on hover for Lucee functions, member functions, tags and tag attributes ([#12](https://github.com/ilich/vscode-coldfusion/issues/12)). The hover shows the syntax, description, parameters and a link to docs.lucee.org, and warns when the Lucee version in `server.json` (`app.cfengine`) is older than the one that added the function, tag, attribute or parameter. Without a readable Lucee version the latest Lucee is assumed. It works offline. It is off by default: turn it on with the `cfml.docs.hover.enabled` setting.
- The hover says when a function, tag or attribute is deprecated, with the advice from the Lucee docs, such as "use instead ListCompact". It covers 36 functions and tags and 35 attributes.
- **CFML: Open Lucee Documentation** opens the docs.lucee.org page for the function, tag or attribute at the cursor. It is in the editor's context menu in CFML and CFScript files.
### Fixed
- Highlighting of modern Lucee syntax in CFScript and tag expressions:
  - The Elvis operator `a ?: b` is colored as one operator, and safe navigation `user?.name` as property access, not as the ternary `?`.
  - Java class paths in `import java.util.HashMap;` and `new java:java.util.HashMap()` are colored as class names, and the `java:` prefix is no longer read as the ternary `:`.

## v1.2.0 - 2026-12-13
### Added
- DocBox support. DocBox comments are highlighted, including `@param`, `@return`, `@throws` and the other tags.
- Typing `/**` above a function, component or property suggests a DocBox comment filled in from the declaration. Typing `@` in a DocBox comment suggests tags and argument names.
- **CFML: Add DocBox Documentation** adds a DocBox comment, or the missing `@param` and `@return` lines, to the declaration at the cursor. In tag-based components it adds missing `hint` attributes.
- **CFML: Generate DocBox Documentation**, **CFML: Open DocBox Documentation** and **CFML: Install DocBox** run DocBox through CommandBox. The documentation is HTML in `docs/` by default; the `cfml.docbox.*` settings change the format, folders, mapping, excludes and title. If CommandBox or DocBox isn't installed, the commands say what to install and how. HTML documentation is shown through a small web server built into the extension, because DocBox's pages don't work when opened as files. It listens only on `127.0.0.1`; set its port with `cfml.docbox.serverPort`.
- **CFML: Install Lucee Server** sets up Lucee for the workspace folder's CommandBox server in `server.json`, and **CFML: Update Lucee Server** changes its version. Both list the stable Lucee versions from ForgeBox with the latest selected. Update also updates CommandBox's CFConfig module first, because older CFConfig versions can't start Lucee 8. Neither starts the server, and the Lucee version never changes without one of these commands.
- Support for `.cfs` files, Lucee's script-only templates (Lucee 6 and later). They open as **CFScript** and are highlighted as CFScript from the first line. Function snippets, DocBox comments and the Lucee server buttons work in them, and `Ctrl+/` (`Cmd+/` on macOS) comments lines with `//`. Tag snippets aren't offered, because `.cfs` files can't contain tags.
- **CFML: Start Lucee Server** runs the workspace folder's CommandBox server in a terminal (`box server start --console`), where its log appears. **CFML: Stop Lucee Server** stops it. Both are on the Run button in the editor title bar of CFML files.
### Changed
- CFML function and tag snippets are generated from the [Lucee documentation](https://docs.lucee.org/) instead of cfdocs: 840 functions and 119 tags. Each snippet's documentation links to its page on docs.lucee.org and lists parameter aliases. 56 functions that cfdocs didn't have, such as `argon2Hash` and `redisCommand`, are included.
- Snippets for tags that need a body, such as `cflock`, `cftransaction` and `cfcatch`, insert the closing tag.
- Function names follow the Lucee documentation's capitalization, in camelCase. 44 names change case, for example `isJson` (was `isJSON`) and `createTimeSpan` (was `createTimespan`). CFML function names are case-insensitive, so existing code is unaffected.
### Removed
- Snippets for the 322 functions and 51 tags that the Lucee docs don't cover, most of them Adobe ColdFusion only, such as `spreadsheetNew` and `cfgrid`. Their bare names, such as `cfgrid`, are no longer highlighted as tags inside CFScript.
- Choice lists for parameter values, such as `${1|true,false|}`. The Lucee docs don't list allowed values.
### Fixed
- Word-based suggestions are no longer hidden while CFML snippets are enabled ([#46](https://github.com/ilich/vscode-coldfusion/issues/46)). Variable and function names from your files are suggested next to the snippets. The `editor.wordBasedSuggestions` setting decides where the words come from: `matchingDocuments` (the default) uses open files of the same language (CFML or CFScript), `currentDocument` only the file you're editing, `allDocuments` every open file, and `off` turns them off. The word you're typing, number-only words and words that are already snippet names, such as `abs`, aren't suggested.

## v1.1.0 - 2026-11-30
### Removed
- The **CFML: Toggle Line Comment** and **CFML: Toggle Block Comment** commands, and the extension's `Shift+Alt+A` (`Shift+Option+A` on macOS) binding. **CFML: Toggle Comment** replaces both (see Changed).
- The `CFML Light` and `CFML Dark` color themes. Syntax highlighting works with any theme. If you used them, pick another theme (VS Code falls back to its default). To keep a separate color for CFML tags, add the `editor.tokenColorCustomizations` setting shown in the README.
### Changed
- Requires VS Code 1.146 or newer.
- Updated CFML function and tag snippets from the latest [cfdocs](https://cfdocs.org/): 1,106 functions (was 734) and 166 tags (was 159). Function names follow cfdocs capitalization, for example `javaCast` and `getTimeZone`. `directorySize`, which cfdocs removed, is gone.
- Syntax highlighting recognizes the CFML tags added to cfdocs since the grammar was last generated, such as `cfstopwatch` and `cfhtmlbody`.
- `<script>` blocks are colored with VS Code's built-in JavaScript grammar, so modern JavaScript (`async`, template literals, arrow functions) is highlighted correctly. SQL in `<cfquery>` and in CFScript strings such as `queryExecute()` uses VS Code's built-in SQL grammar. CFML tags and `#expressions#` inside them keep their CFML colors.
- One comment shortcut, `Ctrl+/` (`Cmd+/` on macOS), runs the new **CFML: Toggle Comment**. Without a selection, it comments or uncomments the current line: `//` in CFScript and `<script>`, `--` in `<cfquery>`, `<!--- --->` in tag markup. With a selection, it comments or uncomments exactly the selected text: `/* */` in CFScript, `<script>` and `<cfquery>`, `<!--- --->` in tag markup. If you bound keys to `cfml.toggleLineComment` or `cfml.toggleBlockComment`, bind them to `cfml.toggleComment` instead.
- Rewrote the README: keyboard shortcuts for Windows/Linux and macOS, how to use snippets, the list of multi-tag snippets, how to give CFML tags their own color in any theme, and known limitations. The extension is in active development again, and a roadmap is coming soon.
### Fixed
- Tag snippets no longer insert two spaces before the first attribute (for example `<cfargument  name="">`).
- Snippet documentation shows `false` and `0` default values, and no longer doubles the period before **Default:**.
- Commenting no longer fails when no editor is active.
- Commenting a line of tag markup can be undone with the same shortcut. Before, it added `<!--- --->` but couldn't remove it.
- Numeric struct keys in dot notation, such as `cameras.2746 = "Front"`, no longer break the syntax highlighting of the rest of the file ([#43](https://github.com/ilich/vscode-coldfusion/issues/43)).

## v1.0.1 - 2018-01-01
### Added
- CFML tags support to CFScript context.
### Changed
- Fixed https://github.com/ilich/vscode-coldfusion/issues/36.

## v1.0.0 - 2017-12-29
### Added
- `CFML Light` and `CFML Dark` themes with CFML tags support.
- `cfml.snippets.enabled` setting.
### Changed
- Changed language ID to be `cfml`.
- Updated syntax highlighting based on the latest TextMate ColdFusion bundle. New syntax file understands built-in CFML tags.
- Updated CFML snippets using https://cfdocs.org/ content.
- Line comments (`CTRL+/`) and block comments (`SHIFT+ALT+A`) take current context into account.
- Fixed https://github.com/ilich/vscode-coldfusion/issues/32.
- Fixed https://github.com/ilich/vscode-coldfusion/issues/27.

## v0.0.11 - 2017-08-25
### Added
- `WriteDump` snippet.
### Changed
- Use CFML comments by default instead of CFScript comments.

## v0.0.10 - 2017-07-18
### Changed
- Use `lang-cfml` as the language identifier for the extension due some other extension compatibility issues.

## v0.0.9 - 2017-07-17
### Changed
- Use `cfml` instead of `lang-cfml` as the language identifier for the extension.

## v0.0.8 - 2017-07-16
### Added
- Extension logo.

## v0.0.7 - 2017-07-16
### Changed
- Updated syntax highlighting based on SublimeText bundle.

## v0.0.6 - skipped

## v0.0.5 - skipped

## v0.0.4 - 2016-11-23
### Added
- Language configuration: comments support.

## v0.0.3 - 2016-02-16
### Changed
- Updated syntax highlighting and added snippets TextMate ColdFusion bundle.

## v0.0.2 - 2016-02-14
### Changed
- Syntax highlighting and refactoring.

## v0.0.1 - 2015-11-29
### Added
- Initial Release.