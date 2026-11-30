# CFML Language Support for Visual Studio Code

Syntax highlighting, snippets and context-aware comments for CFML (ColdFusion Markup Language) in Visual Studio Code. It works with Adobe ColdFusion and Lucee code, in both tag-based and script-based (CFScript) style.

## Features

- **Syntax highlighting** for `.cfm`, `.cfml` and `.cfc` files: CFML tags, CFScript, and embedded HTML, CSS, JavaScript and SQL. It works with any color theme. `<script>` blocks are colored by VS Code's own JavaScript highlighting, and `<cfquery>` and SQL strings in CFScript (such as `queryExecute()`) by VS Code's SQL highlighting, so they look the same as in `.js` and `.sql` files. CFML tags and `#expressions#` inside them are still colored as CFML.
- **Snippets for 1,106 CFML functions and 166 CFML tags,** generated from [cfdocs](https://cfdocs.org/). Each snippet shows the documentation: description, usage and parameters, including allowed values.
- **Multi-tag snippets** for common structures, such as `cfif`/`cfelse`, `cfswitch`, `cftry`/`cfcatch` and the different kinds of `cfloop`.
- **Context-aware comments.** Toggle Line Comment and Toggle Block Comment use the right comment style for where the cursor is: `<!--- --->` in tag markup, `//` and `/* */` in CFScript and `<script>` blocks, and `--` in `<cfquery>`.

## Requirements

VS Code 1.146 or newer.

## Keyboard shortcuts

These shortcuts work in CFML files, and replace VS Code's built-in comment shortcuts there:

| Command | Windows / Linux | macOS |
| --- | --- | --- |
| **CFML: Toggle Line Comment** | `Ctrl+/` | `Cmd+/` |
| **CFML: Toggle Block Comment** | `Shift+Alt+A` | `Shift+Option+A` |

- **Toggle Line Comment:** in CFScript, `<script>` and `<cfquery>`, it comments or uncomments every selected line. In tag markup, it wraps the current line in `<!--- --->`.
- **Toggle Block Comment:** it wraps the selection in a block comment, or removes one.

You can also run both commands from the Command Palette: `Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS. To change the shortcuts, open Keyboard Shortcuts (`Ctrl+K Ctrl+S` on Windows/Linux, `Cmd+K Cmd+S` on macOS) and search for `cfml`.

## Using snippets

Start typing a function or tag name, such as `listLast`, `cfoutput` or `cfloop`, and pick the snippet from the suggestions. To open the suggestions yourself, press `Ctrl+Space`. That's the same key on Windows, Linux and macOS.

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

## Settings

Open Settings with `Ctrl+,` on Windows/Linux or `Cmd+,` on macOS.

| Setting | Default | Description |
| --- | --- | --- |
| `cfml.snippets.enabled` | `true` | Show the CFML function and tag snippets. After changing it, reload the window (**Developer: Reload Window**) for the change to take effect. |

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
- **Line comments in tag markup only add a comment.** Toggle Line Comment wraps just the first selected line in `<!--- --->`, and running it again doesn't remove it. To comment out several lines of markup, or to remove the comment, use Toggle Block Comment.
- **No IntelliSense.** The extension provides highlighting, snippets and comments only. There's no code completion based on your own code, no go-to-definition and no error checking.

## Project status

This extension gets maintenance updates: compatibility with current VS Code, refreshed cfdocs snippets, and fixes. For a CFML extension with more language features, see [vscode-cfml](https://github.com/KamasamaK/vscode-cfml).

Found a problem? Open an issue at [github.com/ilich/vscode-coldfusion/issues](https://github.com/ilich/vscode-coldfusion/issues).

## Contributing

See [CONTRIBUTING.md](https://github.com/ilich/vscode-coldfusion/blob/master/CONTRIBUTING.md) for building, testing and packaging the extension, and for syncing the snippets and grammar with cfdocs.

## Acknowledgements

- [`coldfusion.tmbundle`](https://github.com/textmate/coldfusion.tmbundle), on which the syntax highlighting is based.
- [`vscode-cfml`](https://github.com/KamasamaK/vscode-cfml), [`sublimetext-cfml`](https://github.com/jcberquist/sublimetext-cfml), [`sublimetext-coldfusion`](https://github.com/SublimeText/ColdFusion) and [Ortus Solutions](https://www.ortussolutions.com), for inspiring some of the features and the CFML parser's regular expressions.
- [`cfdocs`](https://github.com/foundeo/cfdocs), the source of the snippets and their documentation.
- Everyone who contributed [pull requests](https://github.com/ilich/vscode-coldfusion/pulls) and [issues](https://github.com/ilich/vscode-coldfusion/issues). Thank you!

## License

[MIT](https://github.com/ilich/vscode-coldfusion/blob/master/LICENSE)
