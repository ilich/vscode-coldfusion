# DocBox support — design

Date: 2026-12-10. Status: approved.

## Intent

CFML developers, Lucee first, should be able to write [DocBox](https://docbox.ortusbooks.com/) documentation comments and turn them into an API documentation site without leaving VS Code. Writing the comments should be quick, with a generated skeleton and completion, and easy to read, with highlighting inside the comment. Generating the site should take one command, with sensible defaults (HTML into `docs/`) that a project can change in its settings.

DocBox comes from [commandbox-docbox](https://github.com/Ortus-Solutions/commandbox-docbox), a [CommandBox](https://commandbox.ortusbooks.com/) module that adds `box docbox generate`. It needs only CommandBox (2.5+), not the BoxLang runtime, so it works for Lucee and Adobe ColdFusion projects. The BoxLang module `bx-docbox` (`boxlang module:docbox`) was considered and rejected for that reason.

## Goals

1. **Install DocBox.** A command runs `box install commandbox-docbox`.
2. **Generate documentation.** A command runs `box docbox generate` for the workspace with the settings below. Defaults: HTML strategy, output into `docs/` in the workspace folder.
   - *Existing files (my call):* many projects keep their own files in `docs/`. If the output folder exists and holds anything other than a previous DocBox run, the extension asks once before generating: "`docs/` already has files that DocBox didn't create. Generate into it anyway?", with **Generate** and **Change Folder…** (which opens the `cfml.docbox.outputDir` setting). An empty folder, a missing one, or one holding only earlier DocBox output is used without asking. How to recognize earlier DocBox output (for example DocBox's `index.html` and folder layout) is left to the builder.
3. **Open documentation.** A command opens the generated `index.html` in the browser. After a successful HTML generation, the notification offers the same as a button.
4. **Friendly setup failures.**
   - `box` not found: explain that DocBox needs CommandBox and link to its installation page.
   - DocBox not installed (CommandBox reports that `docbox generate` is an unknown command): offer to run the install command, then generate again.
   - Any other failure: say generation failed and point to the "DocBox" output panel.
5. **Highlighting inside `/** */` doc comments** in CFScript, which covers script components and `<cfscript>` blocks. *One-line comments (my call):* the grammar's doc-comment rule only starts when `/**` ends its line, so `/** Returns the user. */` isn't treated as a doc comment today. DocBox reads those too, so the rule is widened to accept them (but not the empty `/**/`), with grammar tests. *HTML (my call):* descriptions keep today's HTML highlighting; the injection adds DocBox rules alongside it rather than replacing it. Highlighted parts:
   - block tags: `@param`, `@return`, `@throws`, `@author`, `@version`, `@since`, `@deprecated`, `@see` and any other `@name` (DocBox documents unknown tags too);
   - the argument name after `@param`, and DocBox's `@argName description` form;
   - sub-attributes after a dot: `@argName.deprecated`, `@argName.doc.type`;
   - `@doc.type` values, including generics: `Array<User>`, `Struct<String,Any>`, `Struct<Numeric,Array<String>>`;
   - the exception type after `@throws`.
6. **Comment skeleton**, the main time saver. A completion item is offered when a line is just `/**`, as in the docblocker extension. Accepting it inserts a comment for the declaration that follows:
   - **function:** a description placeholder, one `@param` per argument (name, plus a placeholder for its description), and `@return` with a placeholder unless the return type is `void`;
   - **component / interface:** a description placeholder;
   - **property:** a description placeholder.

   Placeholders are snippet tab stops, in order.
7. **Hints for tag-based components.** DocBox reads `hint` attributes on `<cfcomponent>`, `<cffunction>`, `<cfargument>` and `<cfproperty>`. The command **CFML: Add DocBox Documentation** fills in what's missing for one declaration:
   - *Which declaration (my call):* the function that contains the cursor, including its body and, for `<cffunction>`, its `<cfargument>` tags. Outside any function, the declaration on the cursor's line or the next one below. This needs the scanner to search backwards to the enclosing function, skipping strings and comments.
   - in CFScript, when the declaration has no doc comment, it inserts the same skeleton as goal 6 above the declaration;
   - *in CFScript, when it already has one (my call):* it adds only the missing `@param` lines (for undocumented arguments) and a missing `@return`, inside the existing comment, after its last line. It never changes existing lines. If nothing is missing, it says so. A `hint="…"` attribute on a script function counts as its description: no description placeholder is added, but missing `@param` lines still are;
   - in tag markup it adds `hint=""` to the tag and, for `<cffunction>`, to each of its `<cfargument>` tags that has no `hint`, with the cursor in the first empty hint. Existing hints are never changed.
8. **Completion inside doc comments:**
   - after `@`: the block tags from goal 5, plus the current function's argument names (for `@argName description`);
   - after `@param `: the current function's argument names that aren't documented yet.
   - "Current function" means the declaration that follows the comment.

## Non-goals

- The BoxLang module `bx-docbox`, and BoxLang (`.bx`, `.bxs`) files.
- Warnings when an `@param` names an argument that doesn't exist, and hover documentation for the user's own functions. Both need real parsing and belong to the language-server phase of the roadmap.
- Previewing the documentation inside VS Code. It opens in the browser.
- Installing CommandBox itself.
- A full CFML parser. Reading declarations uses a lightweight scanner (see Approaches).

## Anti-goals

These would count as failures even if the feature technically works:

- **Silent failures.** A generation that fails without telling the user why, or that reports success when `box` failed.
- **Editing code the user didn't ask to change.** The skeleton and the hint command only insert. They never rewrite existing comments or hints.
- **Highlighting regressions** outside doc comments, or a doc comment that doesn't end at `*/`.
- **A skeleton for the wrong declaration,** for example the function after next when the scanner can't read the next one. If the declaration can't be read, insert a plain `/** */` with a description placeholder instead.
- **Blocking the editor.** Generation runs in the background with a cancellable progress notification.

## Constraints

- VS Code `^1.146.0`. No runtime dependencies: the extension ships without `node_modules`.
- `box` runs as a child process (`execFile`, not a shell) with arguments passed as an array, so paths and titles with spaces or quotes are safe. Each `box` call starts a JVM and takes seconds.
- commandbox-docbox has no config file. Everything goes on the command line: `source`, `mapping`, `excludes`, `strategy`, and strategy properties as `strategy-<property>=<value>` (`strategy-outputDir`, `strategy-projectTitle`). The README's JSON-array `source` form isn't supported by the code, so it isn't used.
- Strategy class names: `docbox.strategy.api.HTMLAPIStrategy` (default), `docbox.strategy.json.JSONAPIStrategy`, `docbox.strategy.uml2tools.XMIStrategy`. XMI writes one file (`outputFile`), not a directory.
- Lucee is the reference engine. The script syntax read by the scanner is the same in Adobe ColdFusion.
- `syntaxes/cfml.tmLanguage` is edited by hand, with targeted edits. The Lucee docs sync must still find exactly one tag-name rule.
- Highlighting must work with any color theme: use standard scope names.
- Existing behavior stays: snippets, `CFML: Toggle Comment`, `ScriptContext` and its fixtures, the embedded JavaScript and SQL highlighting.

## Approaches

**Highlighting.**
- *Chosen:* a separate injection grammar, `syntaxes/docbox.tmLanguage.json`, injected into `comment.block.documentation.cfml`. It's small, readable and testable on its own. The existing `@tag` rule inside `cfml.tmLanguage`'s doc comment rule is removed, so the two don't compete. Its HTML embedding for the description after a tag must be kept (moved into the injection, or kept in the remaining rule).
- *Rejected:* extending that rule in `cfml.tmLanguage`. No new file, but more hand edits in a 7,000-line plist that's hard to review.

**Reading declarations (skeleton, hint command, argument completion).**
- *Chosen:* a lightweight scanner in `src/parser/`, like `ScriptContext`. It reads only the next declaration after a position: a script `function` (with access modifier, return type, arguments with `required`, types and defaults, possibly over several lines), `component`, `interface` or `property`, or a `<cffunction>` with its `<cfargument>` tags, `<cfcomponent>` or `<cfproperty>`.
- *Rejected:* a real CFML parser. Robust, but much bigger, and it belongs in the language-server phase.

**Running `box`.**
- *Chosen:* run `box` directly as a child process. Its output streams to a "DocBox" output channel. The extension sees the exit code and output, so it can show "Open docs" on success and the right message on failure, with a cancellable progress notification.
- *Rejected:* a VS Code task in the terminal. Users see a live terminal and can rerun it from the tasks menu, but detecting success for the "Open docs" button is clumsier, and the environment differs between platforms.

## Settings

All `resource`-scoped, so a project can set them in `.vscode/settings.json`. Paths are relative to the workspace folder.

| Setting | Default | Meaning |
| --- | --- | --- |
| `cfml.docbox.boxPath` | `box` | The CommandBox executable. |
| `cfml.docbox.source` | `.` | Folder to document. |
| `cfml.docbox.mapping` | empty | Base mapping for the source folder. Empty means the source folder's name. *(Builder's call: confirm commandbox-docbox's behavior with an empty mapping.)* |
| `cfml.docbox.excludes` | a regex excluding tests and installed dependencies | Passed as `excludes`. *(Builder's call: pick the regex after checking what DocBox matches it against.)* |
| `cfml.docbox.outputDir` | `docs` | Output folder. For XMI, the `.uml` file is written inside it. |
| `cfml.docbox.format` | `HTML` | `HTML`, `JSON` or `XMI`, mapped to the strategy classes above. |
| `cfml.docbox.projectTitle` | empty | Empty means the workspace folder's name. |

Toggling snippets with `cfml.snippets.enabled` doesn't affect DocBox completion. Whether DocBox completion needs its own on/off setting is left to the builder; the default is on.

## Commands

| Command | Title |
| --- | --- |
| `cfml.docbox.install` | CFML: Install DocBox |
| `cfml.docbox.generate` | CFML: Generate DocBox Documentation |
| `cfml.docbox.open` | CFML: Open DocBox Documentation |
| `cfml.docbox.document` | CFML: Add DocBox Documentation |

In a multi-root workspace, install and generate ask for the folder with a quick pick (skipped when there's one folder). Generate and open use the active editor's folder when there is one.

## Left to the builder

- Whether `box install commandbox-docbox` installs DocBox globally (as a CommandBox system module) or into the current project's `box.json`. Verify by installing it locally and running `docbox generate` from another directory. Run the install in the chosen workspace folder either way. If it is per project, the install command and the "not installed" check must say so.
- How to detect "DocBox not installed" reliably from `box` output or exit code.
- The exact TextMate scope names, as long as they're standard (for example `keyword.other.documentation`, `variable.parameter`, `entity.name.type`).
- Scanner details and its fallback, within the anti-goals above.
- The skeleton's exact layout (blank line after the description, alignment).
- Tests: grammar tests for the injection grammar in `scripts/grammar.test.mts` (the harness needs injection support); extension tests for the scanner, the skeleton, the hint command and completion; unit tests with a fake `box` executable for the generate and install flows, including failures. No test may need CommandBox or the network.
- Docs: README (user-facing feature and settings), CHANGELOG, CONTRIBUTING (layout, tests).
