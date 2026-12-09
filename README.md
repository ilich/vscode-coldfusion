# CFML Language Support for Visual Studio Code

Syntax highlighting, snippets and context-aware comments for CFML (ColdFusion Markup Language) in Visual Studio Code, in both tag-based and script-based (CFScript) style.

**Lucee first.** The extension is built around [Lucee](https://www.lucee.org/), the open-source CFML engine: Lucee is the reference for its language support, and the planned server, debugging, testing and profiling features work with Lucee servers. Code written for other CFML engines, such as Adobe ColdFusion, is supported wherever the language is the same.

> **The extension is in active development.** See the [roadmap](https://github.com/ilich/vscode-coldfusion/blob/main/docs/ROADMAP.md) for what's planned. Feature requests and bug reports are welcome in the [issue tracker](https://github.com/ilich/vscode-coldfusion/issues).

## Features

- **Syntax highlighting** for `.cfm`, `.cfml` and `.cfc` files: CFML tags, CFScript, and embedded HTML, CSS, JavaScript and SQL. It works with any color theme. `<script>` blocks are colored by VS Code's own JavaScript highlighting, and `<cfquery>` and SQL strings in CFScript (such as `queryExecute()`) by VS Code's SQL highlighting, so they look the same as in `.js` and `.sql` files. CFML tags and `#expressions#` inside them are still colored as CFML.
- **Snippets for 840 CFML functions and 119 CFML tags,** generated from the [Lucee documentation](https://docs.lucee.org/). Each snippet shows the documentation: description, usage, parameters with their defaults, and a link to the full page on docs.lucee.org.
- **Multi-tag snippets** for common structures, such as `cfif`/`cfelse`, `cfswitch`, `cftry`/`cfcatch` and the different kinds of `cfloop`.
- **DocBox documentation.** DocBox comments (`/** … */` with `@param`, `@return` and the other tags) are highlighted. Typing `/**` above a function, component or property, or running **CFML: Add DocBox Documentation**, fills in the comment from the declaration. You can generate HTML, JSON or XMI documentation for your project with [DocBox](https://docbox.ortusbooks.com/), without leaving VS Code.
- **Context-aware comments.** One shortcut comments or uncomments the current line or the selection, in the right comment style for where the cursor is: `<!--- --->` in tag markup, `//` and `/* */` in CFScript and `<script>` blocks, and `--` and `/* */` in `<cfquery>`.

## Requirements

VS Code 1.146 or newer.

## Keyboard shortcuts

In CFML files, this shortcut replaces VS Code's built-in Toggle Line Comment:

| Command | Windows / Linux | macOS |
| --- | --- | --- |
| **CFML: Toggle Comment** | `Ctrl+/` | `Cmd+/` |

Press it again to remove the comment.

- **Without a selection,** it comments the current line: `//` in CFScript and `<script>`, `--` in `<cfquery>`, and `<!--- --->` around the line in tag markup.
- **With a selection,** it comments exactly the selected text, even part of a line: `/* */` in CFScript, `<script>` and `<cfquery>`, and `<!--- --->` in tag markup.

VS Code's Toggle Block Comment (`Shift+Alt+A` on Windows/Linux, `Shift+Option+A` on macOS) doesn't know which part of a CFML file you're in. Use `Ctrl+/` / `Cmd+/` with a selection instead.

You can also run the command from the Command Palette: `Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS. To change the shortcuts, open Keyboard Shortcuts (`Ctrl+K Ctrl+S` on Windows/Linux, `Cmd+K Cmd+S` on macOS) and search for `cfml`.

## Using snippets

Start typing a function or tag name, such as `listLast`, `cfoutput` or `cfloop`, and pick the snippet from the suggestions. To open the suggestions yourself:

| Windows / Linux | macOS |
| --- | --- |
| `Ctrl+Space` | `Ctrl+Space` or `Option+Esc` |

On macOS, `Ctrl+Space` (Control, not Command) is often taken by the system shortcut for switching input sources, so the suggestions don't open. Use `Option+Esc`, or turn off **Select the previous input source** in **System Settings → Keyboard → Keyboard Shortcuts → Input Sources**. If no shortcut works, check that the status bar shows **CFML** as the file's language.

- **Placeholders:** after you insert a snippet, press `Tab` to move between its placeholders. A placeholder with a fixed set of values offers them as a dropdown list.
- **Optional parameters:** function snippets include only the required parameters. The optional ones are listed in the snippet's documentation.
- **The leading `<`:** tag snippets work whether or not you've already typed `<`.

Multi-tag snippets:

| Snippet | Inserts |
| --- | --- |
| `cfif/cfelse`, `cfif/cfelseif/cfelse` | A `cfif` block with `cfelse` (and `cfelseif`) |
| `cfswitch`, `cfswitch/cfdefaultcase` | A `cfswitch` block with a `cfcase` (and `cfdefaultcase`) |
| `cftry/cfcatch`, `cftry/cffinally`, `cftry/cfcatch/cffinally` | A `cftry` block |
| `cfset` | `<cfset variable = expression>` |
| `cfloop: index loop`, `cfloop: conditional loop` | A `from`/`to` loop or a `condition` loop |
| `cfloop: looping over a date or time range` | A loop with a `CreateTimeSpan` step |
| `cfloop: looping over a query`, `cfloop: struct`, `cfloop: list`, `cfloop: file` | A loop over a query, struct, list or file |
| `cfloop: array using item`, `cfloop: array using index` | A loop over an array |

## DocBox documentation

[DocBox](https://docbox.ortusbooks.com/) builds API documentation from the comments in your components. The extension highlights those comments, helps you write them, and runs DocBox for you.

### Writing DocBox comments

- **Type `/**`** on the line above a function, component, interface or property and pick the suggestion. It inserts a comment with a description, an `@param` line for each argument and `@return` for functions that return a value. Press `Tab` to move between the descriptions.
- **Type `@`** inside a DocBox comment to see the tags (`@param`, `@return`, `@throws`, `@author` and others) and the function's argument names. After `@param`, only arguments that aren't documented yet are suggested.
- **CFML: Add DocBox Documentation** documents the declaration at the cursor. In CFScript it adds a comment above it, or only the missing `@param` and `@return` lines to an existing one. In tag-based components it adds `hint=""` to `<cffunction>`, `<cfargument>`, `<cfcomponent>` and `<cfproperty>` tags that don't have one.

### Generating documentation

DocBox runs inside [CommandBox](https://commandbox.ortusbooks.com/), so install CommandBox first: see [Installing CommandBox](https://commandbox.ortusbooks.com/setup/installation). After installing CommandBox, restart VS Code so it finds the `box` command. Then run **CFML: Install DocBox**, or run `box install commandbox-docbox` in a terminal. You only need to do this once per computer.

You don't have to remember these steps: if CommandBox isn't installed, the DocBox commands say so and link to its installation page, and if DocBox isn't installed, **CFML: Generate DocBox Documentation** offers to install it. If CommandBox is installed somewhere that isn't on your `PATH`, choose **Set Path** and enter the full path to `box` in the `cfml.docbox.boxPath` setting.

| Command | What it does |
| --- | --- |
| **CFML: Generate DocBox Documentation** | Generates documentation for the workspace folder. By default, HTML in `docs/`. If DocBox isn't installed, it offers to install it. |
| **CFML: Open DocBox Documentation** | Opens the generated HTML documentation in your browser. |
| **CFML: Install DocBox** | Installs DocBox in CommandBox (`box install commandbox-docbox`). |
| **CFML: Add DocBox Documentation** | Adds a DocBox comment or missing hints to the declaration at the cursor (see above). |

DocBox's output appears in the **DocBox** output panel. If the output folder already has files that DocBox didn't create, such as your own Markdown files in `docs/`, the extension asks before generating into it.

## Settings

Open Settings with `Ctrl+,` on Windows/Linux or `Cmd+,` on macOS.

| Setting | Default | Description |
| --- | --- | --- |
| `cfml.snippets.enabled` | `true` | Show the CFML function and tag snippets. After changing it, reload the window (**Developer: Reload Window**) for the change to take effect. |
| `cfml.docbox.boxPath` | `box` | The CommandBox executable. Set a full path if `box` isn't on your `PATH`. |
| `cfml.docbox.source` | `.` | The folder to document, relative to the workspace folder. |
| `cfml.docbox.mapping` | (empty) | The base mapping (package name) of the source folder, for example `myapp`. Empty means the source folder's name. |
| `cfml.docbox.excludes` | test and dependency folders | A regular expression for files and folders DocBox skips. The default skips `test`, `tests`, `testbox`, `coldbox`, `modules` and `node_modules`. Empty documents everything. |
| `cfml.docbox.outputDir` | `docs` | Where the documentation is written, relative to the workspace folder. |
| `cfml.docbox.format` | `HTML` | `HTML`, `JSON`, or `XMI` (a `docbox.uml` file for UML tools). |
| `cfml.docbox.projectTitle` | (empty) | The title shown in the documentation. Empty means the workspace folder's name. |

## Coloring CFML tags

Your color theme colors CFML tags like any other tags, so `<cfoutput>` looks the same as `<div>`. To give CFML tags their own color in any theme, add this to your `settings.json` (**Preferences: Open User Settings (JSON)**):

```json
"editor.tokenColorCustomizations": {
    "textMateRules": [
        {
            "scope": ["entity.name.tag.cfml", "entity.name.tag.custom.cfml", "keyword.operator.decision.cfml"],
            "settings": { "foreground": "#d7ba7d" }
        }
    ]
}
```

The three scopes are CFML tag names (`cfoutput`), custom tags (`cf_mytag`), and word operators such as `eq`, `neq`, `and` and `contains`. Pick any color. `#d7ba7d` suits dark themes, and `#0066CC` suits light ones.

To use a different color for each theme, put the rules under the theme's name exactly as the theme picker shows it (**Preferences: Color Theme**):

```json
"editor.tokenColorCustomizations": {
    "[Dark 2026]": {
        "textMateRules": [{ "scope": "entity.name.tag.cfml", "settings": { "foreground": "#d7ba7d" } }]
    },
    "[Light 2026]": {
        "textMateRules": [{ "scope": "entity.name.tag.cfml", "settings": { "foreground": "#0066CC" } }]
    }
}
```

To find the scope of any token, run **Developer: Inspect Editor Tokens and Scopes** from the Command Palette and click the token.

Versions before 1.1.0 shipped `CFML Light` and `CFML Dark` color themes. They were removed because the setting above gives the same result with any theme.

## Known limitations

- **Comment context is a heuristic.** To choose a comment style, the extension compares the last opening and closing `<cfscript>`, `<script>` and `<cfquery>` tags before the cursor. Unusual layouts, such as these tag names inside strings or comments, can make it pick the wrong style.
- **A file with no `<cf` tags counts as CFScript,** as in a script-based component.
- **No IntelliSense.** The extension provides highlighting, snippets and comments only. There's no code completion based on your own code, no go-to-definition and no error checking.

## Project status

The extension is in active development again. Version 1.1.0 brings it up to date with current VS Code: snippets refreshed from cfdocs, modern JavaScript and SQL highlighting, and a single context-aware comment shortcut.

**[Roadmap](https://github.com/ilich/vscode-coldfusion/blob/main/docs/ROADMAP.md).** The extension is growing into a complete CFML development environment for VS Code, built around Lucee: code intelligence, diagnostics, formatting, refactoring, security analysis, server management, debugging, TestBox integration and profiling. The roadmap lists the planned phases and their progress.

Found a problem, or missing a feature? Open an issue at [github.com/ilich/vscode-coldfusion/issues](https://github.com/ilich/vscode-coldfusion/issues).

## Contributing

See [CONTRIBUTING.md](https://github.com/ilich/vscode-coldfusion/blob/main/CONTRIBUTING.md) for building, testing and packaging the extension, and for syncing the snippets and grammar with the Lucee docs.

## Acknowledgements

- [`coldfusion.tmbundle`](https://github.com/textmate/coldfusion.tmbundle), on which the syntax highlighting is based.
- [`cfdocs`](https://github.com/foundeo/cfdocs), the source of the snippets in version 1.1.0 and of the JSON format the Lucee docs export uses.
- [Lucee](https://www.lucee.org/) and its [documentation](https://docs.lucee.org/), the source of the snippets and their documentation, including the [language server](https://docs.lucee.org/recipes/language-server.html) and the [debugging](https://docs.lucee.org/categories/debugging.html) tools.
- [CFML Editor](https://github.com/cfmleditor/cfmleditor), [`vscode-cfml`](https://github.com/KamasamaK/vscode-cfml) and its [fork](https://github.com/vadim-sibiryanskiy-yumasoft/vscode-cfml), [`sublimetext-cfml`](https://github.com/jcberquist/sublimetext-cfml) and [`sublimetext-coldfusion`](https://github.com/SublimeText/ColdFusion), for inspiring features of this extension and its roadmap.
- [TestBox](https://www.ortussolutions.com/products/testbox), [CommandBox](https://www.ortussolutions.com/products/commandbox) and [Ortus Solutions](https://www.ortussolutions.com), for the CFML testing, server and package tools.
- [CFLint](https://github.com/cflint/CFLint), the CFML linter.
- [PHP DocBlocker](https://github.com/neild3r/vscode-php-docblocker), the model for docblock generation.
- Everyone who contributed [pull requests](https://github.com/ilich/vscode-coldfusion/pulls) and [issues](https://github.com/ilich/vscode-coldfusion/issues). Thank you!

## License

[MIT](https://github.com/ilich/vscode-coldfusion/blob/main/LICENSE)
