# Project discontinued

Unfortunately, I won't be able to continue development on ColdFusion extension, due to lack of time. I suggest you give https://github.com/KamasamaK/vscode-cfml a try instead.

## Acknowledgements

* [`coldfusion.tmbundle`](https://github.com/textmate/coldfusion.tmbundle) on which the syntax highlighting is based.
* [`vscode-cfml`](https://github.com/KamasamaK/vscode-cfml), [`sublimetext-cfml`](https://github.com/jcberquist/sublimetext-cfml), [`sublimetext-coldfusion`](https://github.com/SublimeText/ColdFusion) and [Ortus Solutions](https://www.ortussolutions.com) as inspiration for some of the features and CFML parser regular expressions.
* [`cfdocs`](https://github.com/foundeo/cfdocs) for documentation and the source for snippets.

## Contributors

There were many contributors to the project. Thank you all for your help! You can find the list of contributors on https://github.com/ilich/vscode-coldfusion/pulls and https://github.com/ilich/vscode-coldfusion/issues pages.

## Features

* **Syntax highlighting**

* **`CFML Light` theme with CFML tags coloring support**.
The theme is based on VS Code `Light+ (default light)` theme. The theme adds special color for standard CFML tags to improve code readability.

* **`CFML Dark` theme with CFML tags coloring support**.
The theme is based on VS Code `Dark+ (default dark)` theme. The theme adds special color for standard CFML tags to improve code readability.

* **Built-in CFML tags and functions snippets**, generated from [cfdocs](https://cfdocs.org/).

## Requirements

VS Code 1.146 or newer.

## Commands

Used in Command Palette (Win/Linux: `CTRL+SHIFT+P`; Mac: `CMD+SHIFT+P`). Can also be bound to Keyboard Shortcuts (Win/Linux: `CTRL+K CTRL+S`; Mac: `CMD+K CMD+S`).

- CFML: Toggle Line Comment (`CTRL+/`)
- CFML: Toggle Block Comment (`SHIFT+ALT+A`)

## Settings

The following are the configurable Settings (Win/Linux: `CTRL+,`; Mac: `CMD+,`) that this extension contributes to VS Code:

- `cfml.snippets.enabled`: Enable built-in CFML tags and functions snippets. [*Default*: `true`]

## Contributing

See [CONTRIBUTING.md](https://github.com/ilich/vscode-coldfusion/blob/master/CONTRIBUTING.md) for building, testing, packaging, and syncing the snippets and grammar with cfdocs.
