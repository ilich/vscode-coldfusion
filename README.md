# CFML Language Support for Visual Studio Code

Syntax highlighting, snippets and context-aware comments for CFML (ColdFusion Markup Language) in Visual Studio Code, in both tag-based and script-based (CFScript) style.

**Lucee first.** The extension is built around [Lucee](https://www.lucee.org/), the open-source CFML engine: Lucee is the reference for its language support, and the planned server, debugging, testing and profiling features work with Lucee servers. Code written for other CFML engines, such as Adobe ColdFusion, is supported wherever the language is the same.

> **The extension is in active development.** See the [roadmap](https://github.com/ilich/vscode-coldfusion/blob/main/docs/ROADMAP.md) for what's planned. Feature requests and bug reports are welcome in the [issue tracker](https://github.com/ilich/vscode-coldfusion/issues).

## Features

- **Syntax highlighting** for `.cfm`, `.cfml` and `.cfc` files, and for `.cfs` script-only templates (Lucee 6 and later): CFML tags, CFScript, and embedded HTML, CSS, JavaScript and SQL. It works with any color theme. `<script>` blocks are colored by VS Code's own JavaScript highlighting, and `<cfquery>` and SQL strings in CFScript (such as `queryExecute()`) by VS Code's SQL highlighting, so they look the same as in `.js` and `.sql` files. CFML tags and `#expressions#` inside them are still colored as CFML.
- **Snippets for 840 CFML functions and 119 CFML tags,** generated from the [Lucee documentation](https://docs.lucee.org/). Each snippet shows the documentation: description, usage, parameters with their defaults, and a link to the full page on docs.lucee.org.
- **Multi-tag snippets** for common structures, such as `cfif`/`cfelse`, `cfswitch`, `cftry`/`cfcatch` and the different kinds of `cfloop`.
- **Documentation on hover.** Hover a Lucee function, member function, tag or tag attribute to see its syntax, description, parameters and a link to its page on docs.lucee.org. It warns when your project's Lucee is older than the version that added it, and when it is deprecated. It works offline. Off by default: turn on `cfml.docs.hover.enabled`.
- **DocBox documentation.** DocBox comments (`/** … */` with `@param`, `@return` and the other tags) are highlighted. Typing `/**` above a function, component or property, or running **CFML: Add DocBox Documentation**, fills in the comment from the declaration. You can generate HTML, JSON or XMI documentation for your project with [DocBox](https://docbox.ortusbooks.com/), without leaving VS Code.
- **Lucee server setup.** **CFML: Install Lucee Server** and **CFML: Update Lucee Server** set the Lucee version of the workspace folder's [CommandBox](https://commandbox.ortusbooks.com/) server, with the latest stable [Lucee](https://www.forgebox.io/view/lucee) version selected. **CFML: Start Lucee Server** and **CFML: Stop Lucee Server** run the server in a terminal, with its log in view.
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
- **Your Lucee version:** if `app.cfengine` in the workspace folder's `server.json` names a Lucee version, such as `lucee@6.2.1`, a function or tag added in a newer Lucee shows "needs Lucee 7.0.2" next to its name, appears below the ones your Lucee has when they match what you typed equally well, and its documentation starts with a warning. Without a `server.json` version, the latest Lucee is assumed and nothing is marked.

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

## Documentation on hover

The hover is off by default. To turn it on, search Settings for `cfml.docs.hover.enabled` and check it, or add this to your `settings.json` (**Preferences: Open User Settings (JSON)**):

```json
"cfml.docs.hover.enabled": true
```

The change takes effect right away, with no reload. **CFML: Open Lucee Documentation** (below) works whether the hover is on or off.

Hover a built-in Lucee function, such as `arrayAppend`, a tag, such as `cfquery`, or a tag attribute, such as `datasource`, to see its documentation: the syntax, a description, the parameters with their types and defaults, the return type, and a link to its page on docs.lucee.org. It works in tags, CFScript, `<cfoutput>` expressions and `#expressions#`.

- **Member functions.** Hover a member function call, such as `items.append(...)`. Lucee has several member functions with the same name for different types (arrays, lists, structs and so on), and the hover can't tell which type `items` is, so it lists every built-in function with that member name.
- **Deprecations.** A deprecated function or tag, such as `listTrim`, starts with what the Lucee docs say about it, for example **Deprecated:** this function is deprecated, use instead ListCompact. A deprecated attribute, such as `dbName` on `cfquery`, is marked "(deprecated)" in the tag's list and explained when you hover the attribute itself.
- **Lucee version.** The hover starts with a warning when the function, tag or attribute needs a newer Lucee than your project uses, for example `Needs Lucee 7.0.2. This project uses Lucee 6.2.1 (server.json).` A parameter that was added later gets a note next to it, such as "needs Lucee 7.0.0". The project's version is read from `app.cfengine` in the workspace folder's `server.json`, for example `lucee@6.2.1`. Without a `server.json`, with plain `lucee` or a version the extension can't read, or with another engine, the latest Lucee is assumed and nothing is flagged.
- **Open the full page.** **CFML: Open Lucee Documentation** in the editor's context menu (right-click) opens the page on docs.lucee.org for the function, tag or attribute at the cursor. If several member functions match, or there is nothing at the cursor, it shows a list to pick from. It has no key binding.

The documentation is bundled with the extension, so hover works offline, and it doesn't depend on `cfml.snippets.enabled`. Other CFML engines' functions, such as Adobe ColdFusion's, aren't covered.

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
| **CFML: Open DocBox Documentation** | Opens the generated HTML documentation in your browser, served by a small web server built into the extension (see below). |
| **CFML: Install DocBox** | Installs DocBox in CommandBox (`box install commandbox-docbox`). |
| **CFML: Add DocBox Documentation** | Adds a DocBox comment or missing hints to the declaration at the cursor (see above). |

DocBox's HTML pages load each class with JavaScript, which browsers don't allow for pages opened as files. So the extension serves the documentation from a small web server of its own, at `http://127.0.0.1:<port>/`. It doesn't run in the background: it starts only when you open the documentation, with **CFML: Open DocBox Documentation** or the **Open Documentation** button after generating, and stops when you close VS Code. It serves only the documentation folder and accepts connections only from your computer. Regenerated documentation shows up when you reload the page. By default it uses any free port. To keep the same address, for example for a bookmark, set `cfml.docbox.serverPort`. If you'd rather use your own web server, serve the output folder with it, for example `npx serve docs`.

DocBox's output appears in the **DocBox** output panel. If the output folder already has files that DocBox didn't create, such as your own Markdown files in `docs/`, the extension asks before generating into it.

## Lucee server

Two commands set the Lucee version of the workspace folder's [CommandBox](https://commandbox.ortusbooks.com/) server. Both show the stable [Lucee](https://www.forgebox.io/view/lucee) versions from ForgeBox, newest first, with the latest selected: press `Enter` to take it, or pick another one. Snapshots, alphas, betas and release candidates aren't listed. The version is saved in the folder's `server.json` (`app.cfengine`, for example `lucee@8.0.0+310`), so everyone who works on the project gets the same Lucee. Neither command starts the server: CommandBox downloads the version the next time the server starts.

| Command | What it does |
| --- | --- |
| **CFML: Install Lucee Server** | Sets up Lucee for a folder that doesn't use it yet. If `server.json` sets another engine, such as Adobe ColdFusion, it asks before switching to Lucee. It never changes the version of a folder that already uses Lucee. |
| **CFML: Update Lucee Server** | Changes the Lucee version of a folder that already uses Lucee. The current version is marked in the list, and you can also pick an older one. It first updates CommandBox's CFConfig module (`box install commandbox-cfconfig --system --force`): CFConfig loads the server's settings each time it starts, and an outdated CFConfig can't start newer Lucee versions. If CFConfig can't be updated, the Lucee version isn't changed. If the server is running, stop and start it to use the new version. |

The Lucee version only changes when you run one of these commands: nothing in the extension updates it on its own. CommandBox installs each Lucee version in a folder of its own, so the old one is left as it was.

The commands need CommandBox (see [Installing CommandBox](https://commandbox.ortusbooks.com/setup/installation)) and an internet connection to get the list of versions from ForgeBox. They use the same `box` as DocBox: the `cfml.docbox.boxPath` setting. Their output appears in the **Lucee** output panel.

### Starting and stopping the server

| Command | What it does |
| --- | --- |
| **CFML: Start Lucee Server** | Runs `box server start --console` for the workspace folder in a terminal named **Lucee: *folder***, where the server's log appears. The terminal is reused each time you start the server. If the server is already running there, the command shows the terminal instead of starting a second one. |
| **CFML: Stop Lucee Server** | Stops the server: it presses `Ctrl+C` in the server's terminal. For a server started outside VS Code, or in the background, it runs `box server stop`. |

In CFML files, both commands are also on the Run button in the editor title bar. You can also stop the server by pressing `Ctrl+C` in its terminal or by closing the terminal. The server uses the settings in the folder's `server.json`, such as the Lucee version and the port.

## Settings

Open Settings with `Ctrl+,` on Windows/Linux or `Cmd+,` on macOS.

| Setting | Default | Description |
| --- | --- | --- |
| `cfml.snippets.enabled` | `true` | Show the CFML function and tag snippets. After changing it, reload the window (**Developer: Reload Window**) for the change to take effect. |
| `cfml.docs.hover.enabled` | `false` | Show Lucee documentation when you hover a built-in function, member function, tag or tag attribute. Takes effect without a reload. |
| `cfml.docbox.boxPath` | `box` | The CommandBox executable, for DocBox and the Lucee server commands. Set a full path if `box` isn't on your `PATH`. |
| `cfml.docbox.source` | `.` | The folder to document, relative to the workspace folder. |
| `cfml.docbox.mapping` | (empty) | The base mapping (package name) of the source folder, for example `myapp`. Empty means the source folder's name. |
| `cfml.docbox.excludes` | test and dependency folders | A regular expression for files and folders DocBox skips. The default skips `test`, `tests`, `testbox`, `coldbox`, `modules` and `node_modules`. Empty documents everything. |
| `cfml.docbox.outputDir` | `docs` | Where the documentation is written, relative to the workspace folder. |
| `cfml.docbox.format` | `HTML` | `HTML`, `JSON`, or `XMI` (a `docbox.uml` file for UML tools). |
| `cfml.docbox.serverPort` | `0` | The port of the built-in web server that shows HTML documentation. `0` picks a free port. |
| `cfml.docbox.projectTitle` | (empty) | The title shown in the documentation. Empty means the workspace folder's name. |

## Emmet

VS Code's built-in [Emmet](https://code.visualstudio.com/docs/editing/emmet) works in CFML files. There are two ways to use it.

**Expand on demand.** Without any setup, run **Emmet: Expand Abbreviation** from the Command Palette after typing an abbreviation such as `.row>.col-md-5` or `ul>li.item-$*3`. To make it quicker, give it a shortcut in your `keybindings.json` (**Preferences: Open Keyboard Shortcuts (JSON)**). Any free key works, for example:

```json
{
    "key": "ctrl+alt+e",
    "command": "editor.emmet.action.expandAbbreviation",
    "when": "editorTextFocus && !editorReadonly && editorLangId == cfml"
}
```

**Show Emmet suggestions as you type.** Add this to your `settings.json` (**Preferences: Open User Settings (JSON)**), so Emmet treats CFML files as HTML:

```json
"emmet.includeLanguages": {
    "cfml": "html"
}
```

Emmet doesn't know which parts of a CFML file are CFScript, so with this setting it also makes suggestions in CFScript: in script components, in `<cfscript>` blocks and in `#expressions#`. For example, typing `user.name` suggests `<user class="name"></user>`. Press `Escape` to dismiss a suggestion you don't want. If you write a lot of CFScript, expanding on demand is less distracting. Emmet's settings apply to every language, so you can't turn its suggestions off for CFML alone.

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
- **`.cfs` files are a language of their own.** They open as **CFScript**, not CFML, so settings you put under `"[cfml]"` in `settings.json` don't apply to them. Add the same settings under `"[cfscript]"`.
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
