# Roadmap

This roadmap describes where the extension is going: from a syntax-highlighting and snippets extension to a complete, open-source CFML development environment for VS Code, built around the [Lucee](https://www.lucee.org/) engine.

It is a living document. Phases are listed in the order we plan to work on them, but nothing here is a promise or a release date. To suggest a change, open an issue or a pull request at [github.com/ilich/vscode-coldfusion](https://github.com/ilich/vscode-coldfusion/issues).

## Contents

- [Vision](#vision)
- [Principles](#principles)
- [Where we are today](#where-we-are-today)
- [Architecture](#architecture)
- [Capability map](#capability-map)
- [Phase 1: Foundation](#phase-1-foundation) (complete)
- [Phase 2: Language server and code intelligence](#phase-2-language-server-and-code-intelligence) (in progress)
- [Phase 3: Diagnostics, formatting and code generation](#phase-3-diagnostics-formatting-and-code-generation)
- [Phase 4: Lucee servers, running and logs](#phase-4-lucee-servers-running-and-logs)
- [Phase 5: Debugging](#phase-5-debugging)
- [Phase 6: Testing with TestBox](#phase-6-testing-with-testbox)
- [Phase 7: Refactoring and security analysis](#phase-7-refactoring-and-security-analysis)
- [Phase 8: Profiling and performance](#phase-8-profiling-and-performance)
- [Phase 9: Data, services and deployment](#phase-9-data-services-and-deployment)
- [Phase 10: Beyond the editor](#phase-10-beyond-the-editor)
- [Supported Lucee versions](#supported-lucee-versions)
- [Out of scope](#out-of-scope)

## Vision

Everything a CFML developer needs, in one free extension:

- **Write code** with completion, documentation, navigation and refactoring that understand your components, functions, variables and scopes.
- **Catch problems early** with diagnostics, linting and security analysis as you type, following the CFML language as Lucee defines it.
- **Run, debug and test** against a Lucee server from inside VS Code: start the server, set breakpoints, step through code, inspect variables, run TestBox specs and see the results in the Test Explorer.
- **Understand performance** with per-line timings, slow-query reports and thread and memory diagnostics from Lucee.
- **Work with the whole application:** datasources, mappings, REST services, logs, packages and deployment.

## Principles

1. **Lucee first.** Lucee is the reference engine: its documentation, its language features (such as `static`, sub-components, Java in CFML and `.cfs` script files) and its tools (CFConfig, the step debugger, ExecutionLog, Java Flight Recorder). Code written for other CFML engines keeps working wherever the language is the same.
2. **Code intelligence without a server.** Completion, navigation, diagnostics and refactoring come from a CFML language server written in TypeScript that ships with the extension, so they work as soon as you open a file, with no Java and no running Lucee server. It follows Lucee's language through the Lucee docs and tag definitions, and our tests check its parser against Lucee's own. Running, debugging, testing and profiling use a Lucee server.
3. **Standard protocols.** Code intelligence through the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/), debugging through the [Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/), tests through the VS Code Testing API, results through [SARIF](https://sarifweb.azurewebsites.net/). Every part can be reused by other editors.
4. **Build on the open-source ecosystem.** Integrate CommandBox, TestBox, the Lucee step debugger and the Lucee docs rather than reinvent them. Credit every project we learn from.
5. **Open and secure.** MIT-licensed, developed in public. No telemetry. Server credentials are kept in VS Code's secret storage, never in settings files. Anything the extension deploys to a server is opt-in and development-only.
6. **Fast on large codebases.** Clear limits and progress reporting, so a project with tens of thousands of templates stays responsive.
7. **Quality gates.** Every feature ships with tests, documentation in the README and an entry in the CHANGELOG.

## Where we are today

Version 1.3.0 provides:

- Syntax highlighting for `.cfm`, `.cfml` and `.cfc` files and `.cfs` script-only templates, with embedded HTML, CSS, JavaScript and SQL.
- Snippets for 840 functions and 119 tags generated from the Lucee docs, plus hand-written multi-tag snippets.
- A context-aware comment command (`Ctrl+/` / `Cmd+/`).
- DocBox support: highlighted doc comments, generated docblocks and `@` completion, and DocBox documentation generated through CommandBox.
- CommandBox server commands: set the Lucee version in `server.json`, and start and stop the server in a terminal.
- Lucee documentation on hover for built-in functions, member functions, tags and tag attributes, off by default (`cfml.docs.hover.enabled`), with a warning when the Lucee version in `server.json` is older than the one that introduced them. **CFML: Open Lucee Documentation** opens the docs.lucee.org page for the word at the cursor.
- Highlighting for modern Lucee syntax: the Elvis and safe-navigation operators, and Java class paths in `import` and `new java:`.
- Snippets that follow the Lucee version in `server.json`: functions and tags added in a newer Lucee are marked "needs Lucee X" and listed lower.
- Hover documentation says when a function, tag or attribute is deprecated.

There is no code intelligence for your own code yet: no completion from your own code, no navigation and no error checking. The CFML parser these will build on is in place (Phase 2), but nothing in the editor uses it yet.

## Architecture

The target architecture has four parts. Each phase below adds to one or more of them.

```text
┌──────────────────────── VS Code extension (TypeScript) ────────────────────────┐
│  Language client · Server explorer · Test controller · Debug configuration     │
│  Log viewer · Datasource explorer · Profiling views · Commands and settings    │
└───────┬─────────────────────┬──────────────────────┬───────────────────────────┘
        │ LSP                 │ DAP                  │ HTTP / CLI
┌───────▼──────────────┐ ┌────▼──────────────────────▼───────────────────────────┐
│ CFML language server │ │ Lucee server, started by CommandBox, Docker or Lucee  │
│ (TypeScript, Node)   │ │ ┌─────────────────────┐ ┌───────────────────────────┐ │
│ Parser · Index ·     │ │ │ Step debugger       │ │ Server tooling: CFConfig, │ │
│ Language features    │ │ │ (Lucee extension)   │ │ logs, opt-in dev helper   │ │
└───────┬──────────────┘ │ └─────────────────────┘ └───────────────────────────┘ │
        │                └───────────────────────────────────────────────────────┘
┌───────▼──────────────────────────────────────────┐
│ Language data: Lucee docs and tag definitions,   │
│ per version                                      │
└──────────────────────────────────────────────────┘
```

- **CFML language server.** Written in TypeScript and shipped with the extension, running in its own Node process. It parses tag markup and CFScript into one syntax tree, indexes the workspace and provides completion, navigation and diagnostics over the Language Server Protocol, without a Lucee server. Its parser is tested against Lucee's `astFromString()` so it reads code the way Lucee does. Lucee's own language server bridge has no language features yet (see [Phase 2](#phase-2-language-server-and-code-intelligence)).
- **Lucee step debugger.** Lucee's own Debug Adapter Protocol server ([lucee/extension-debugger](https://github.com/lucee/extension-debugger)). The extension provides the configuration, path mapping and server setup around it.
- **Lucee server tooling.** Starting, stopping and configuring servers through CommandBox, Docker or a local Lucee installation, and reading logs, datasources and mappings through `.CFConfig.json` and an opt-in development helper.
- **Language data.** Function, tag, member-function and `Application.cfc` setting definitions for snippets, highlighting and the language server, generated from the [Lucee docs](https://github.com/lucee/lucee-docs) and Lucee's tag definitions, tagged with the Lucee version that introduced each item, and marked when the docs say it is deprecated.

The language server and everything built on it work without a Lucee server. Running, debugging, testing and profiling need one.

## Capability map

The full set of capabilities, grouped by area, with the phase that delivers each one. ✅ means available today.

| Area | Capability | Phase |
| --- | --- | --- |
| Editing | Syntax highlighting for tags, CFScript and embedded languages | ✅ |
| Editing | Function and tag snippets | ✅ |
| Editing | Context-aware comments | ✅ |
| Editing | `.cfs` script files | ✅ |
| Editing | Highlighting for modern Lucee syntax | ✅ |
| Editing | Semantic highlighting | 2 |
| Editing | Auto-closing and linked editing of tag pairs, matching-tag navigation | 2 |
| Code intelligence | Completion for built-in and user-defined functions, tags, attributes, scopes, components and variables | 2 |
| Code intelligence | Hover documentation for built-in functions and tags, open Lucee docs | ✅ |
| Code intelligence | Hover documentation for your own code, signature help, inlay hints | 2 |
| Code intelligence | Go to definition, find references, outline, workspace symbols, call and type hierarchy | 2 |
| Code intelligence | HTML, CSS, JavaScript and SQL language features inside CFML files | 2 |
| Code quality | Syntax and semantic diagnostics as you type | 3 |
| Code quality | Lint rules with quick fixes, CFLint compatibility | 3 |
| Code quality | Formatter for tags, CFScript and embedded code | 3 |
| Code generation | Docblocks and DocBox documentation | ✅ |
| Code generation | Docblock options, component and test templates, accessors, constructors | 3 |
| Code generation | Generate missing functions and components from usage | 3 |
| Servers | Set the Lucee version of a CommandBox server, start and stop it | ✅ |
| Servers | Server explorer: CommandBox, Docker and local Lucee servers | 4 |
| Servers | Open the current file in a browser, run scripts, REPL | 4 |
| Servers | `.CFConfig.json` editing, Lucee extensions, log viewer | 4 |
| Debugging | Breakpoints, stepping, variables, watch, debug console | 5 |
| Debugging | Conditional, function and exception breakpoints | 5 |
| Debugging | Attach to local, Docker and remote servers with path mapping | 5 |
| Testing | TestBox specs in the Test Explorer: run, debug, results, coverage | 6 |
| Refactoring | Rename across the project with preview | 7 |
| Refactoring | Extract function or variable, tag-to-script conversion, move component | 7 |
| Security | Security analysis: SQL injection, XSS, CSRF, path traversal and more | 7 |
| Performance | Per-line timings, slow queries and templates, thread and heap diagnostics | 8 |
| Data | Datasource explorer, schema-aware SQL completion, run queries | 9 |
| Services | REST and web-service browser and tester | 9 |
| Deployment | Remote development, file sync and deployment | 9 |
| Packages | `box.json` and ForgeBox package management | 9 |
| Beyond | Framework support, version-upgrade assistant, AI tooling | 10 |

## Phase 1: Foundation

Prepare the codebase, the language data and the grammar for everything that follows.

**Status: complete, released in 1.3.0.**

- [x] **Publish this roadmap** and link it from the README.
- [x] **Lucee language data:** `pnpm run sync:lucee-docs` generates `resources/docs/lucee.json` from the Lucee docs: the syntax, description, parameters, return type, member function, docs link and introduced-in version of every function and tag, and of their parameters and attributes. `Application.cfc` settings are covered as the attributes of `cfapplication`. Deprecated functions, tags and attributes are recorded with the docs' advice, taken from their descriptions because the export has no deprecation field; the docs give the version for only a few of them.
- [x] **Target Lucee version:** read from `app.cfengine` in the workspace folder's `server.json` (for example `lucee@6.2`), so snippets and hover documentation match the Lucee version you deploy to. Without a `server.json`, or when it doesn't name a Lucee version, assume the latest Lucee. Hover documentation warns about newer functions, tags, attributes and parameters, and snippets for newer functions and tags are marked "needs Lucee X" and listed lower.
- [x] **`.cfs` files:** register script-only templates (supported by Lucee) as a CFScript language mode.
- [x] **Grammar coverage for modern Lucee syntax:** `static` members and `static` blocks, sub-components, `import` and Java classes in CFML, closures and arrow functions, tags in script (`http url="…" { … }`), the Elvis and safe-navigation operators, `final` and `abstract`.
- [x] **Grammar regression tests** built on the existing `vscode-textmate` setup, with a test per syntax feature (`scripts/grammar.test.mts`).
- [x] **Inline documentation** ([#12](https://github.com/ilich/vscode-coldfusion/issues/12)): hover documentation for built-in functions, member functions, tags and attributes (syntax, description, parameters, return type and the Lucee version that introduced it), and **CFML: Open Lucee Documentation** for the word at the cursor. Both read a structured docs file generated from the Lucee docs, so they work without a server. The hover warns when `server.json` targets an older Lucee than the item needs, and is off by default (`cfml.docs.hover.enabled`).

## Phase 2: Language server and code intelligence

Replace text matching with a real understanding of CFML code, provided by a CFML language server written in TypeScript that ships inside the extension. It works as soon as a file is opened: no Java, no running server and no setup.

**Status: in progress.** The parser, the Lucee tag definitions and the conformance tests are done. The language server is next.

### Why our own language server

Lucee does not have a working language server yet. Lucee core contains only a TCP JSON-RPC bridge (`LUCEE_LSP_ENABLED`, `LUCEE_LSP_PORT`, `LUCEE_LSP_COMPONENT`, `LUCEE_LSP_STATELESS`, since 6.1.2.13) that hands each message to a handler component, `LSPEndpoint.cfc`, which does not exist. No language features are built in. [lucee/extension-lsp](https://github.com/lucee/extension-lsp) contains the same bridge and is unreleased, and the language server recipe was withdrawn from the Lucee docs as premature ([lucee-docs#1690](https://github.com/lucee/lucee-docs/pull/1690), [discussion](https://dev.lucee.org/t/lucee-lsp-support/17996)).

We considered two other routes:

- **Write the handler in CFML for Lucee's bridge.** Every feature below would still have to be written, in CFML, and code intelligence would need a running Lucee 7 server with the bridge enabled.
- **Use the [BoxLang language server](https://github.com/ortus-boxlang/boxlang-lsp).** It is mature and reads CFML, but it understands CFML the way BoxLang does, with BoxLang's built-in functions, and it needs Java 21 and the BoxLang runtime.

A TypeScript language server has no runtime requirements, follows Lucee's language through the Lucee docs and tag definitions, and is checked against Lucee's own parser in our tests. If Lucee ships language features later, we will look at using them where they are more accurate than ours.

### Foundations

The editing features below build on these, in this order.

- [x] **CFML parser** in TypeScript: tag markup, CFScript and expressions in one syntax tree with source positions. It is tolerant of errors and incomplete code while you type, and re-parses only what changed. It covers every syntax feature in the grammar tests, including `static`, sub-components, Java imports, tags in script, closures and `.cfs` files.
- [x] **Lucee tag definitions:** extend `pnpm run sync:lucee-docs` to record, for every tag, whether it takes a body or needs an end tag, whether and how it can be written in script, and whether its body is parsed differently (as with `cfscript` or `cfquery`), from Lucee's tag library definitions and the docs export. A few core tags that the TLD marks hidden (`cfadmin`, `cfluceeai` and others) aren't in the docs export, so the sync can't see them: they are still listed by hand in `HIDDEN_CORE_TAGS` in `src/parser/tagData.ts`, with facts taken from the same TLD.
- [x] **Conformance with Lucee:** a test suite that compares our parser's tree with Lucee's `astFromString()` on our own CFML fixtures and fails when they disagree on the structure. The Lucee trees (goldens) are generated offline with a Lucee 7 jar and committed; CI checks the parser against them without Java, and users need neither. A corpus of open-source CFML projects is parsed as a separate developer check, which must never crash the parser.
- [ ] **Language server** built on `vscode-languageserver`, running in its own Node process started by the extension, so parsing never blocks the editor. It speaks the standard Language Server Protocol, so other editors can use it too (Phase 10).
- [ ] **Workspace index** of components, interfaces, functions, properties and custom tags, kept up to date as files change, with progress reporting and limits for projects with tens of thousands of templates.
- [ ] **Path resolution:** component dot paths from the workspace root, literal `this.mappings` and `this.customTagPaths` in `Application.cfc`, mappings in `.CFConfig.json`, and `box.json` install paths.
- [ ] **Type inference,** enough for completion after `.`: `new` and `createObject("component", …)`, typed properties and arguments, function `returntype`, literals, and the return types of built-in functions from the Lucee docs.

### Editing features

- [ ] **Completion:** built-in functions and member functions (filtered by the inferred type), tags and attributes, enumerated attribute values, scopes (`variables`, `local`, `arguments`, `this`, `request`, `session`, …), user-defined functions and their arguments, component dot paths, component methods and properties after `.`, `Application.cfc` settings and lifecycle methods, custom tags, and query columns from the select list of the query's SQL.
- [ ] **Hover:** signatures, hints and docblocks for user-defined functions and components. The Phase 1 hover for built-ins moves into the language server.
- [ ] **Signature help** for built-in functions, member functions and user-defined functions, including named arguments.
- [ ] **Inlay hints:** argument names for positional arguments, inferred types (configurable).
- [ ] **Navigation:** go to definition, type definition and implementation; find references; document highlights; call hierarchy; type hierarchy across `extends` and `implements`.
- [ ] **Symbols:** document outline and breadcrumbs for components, functions, properties and tag structure; workspace symbol search.
- [ ] **Code lens:** reference counts and "implemented by" for interfaces (configurable).
- [ ] **Folding and smart selection** by code structure rather than by indentation.
- [ ] **Tag editing:** auto-close tags, linked editing of opening and closing tag names, go to matching tag.
- [ ] **Semantic highlighting** so scopes, parameters, components and functions can be colored by meaning.
- [ ] **Embedded languages:** delegate completion, hover and validation in HTML, CSS and JavaScript regions to VS Code's built-in language services, and SQL in `<cfquery>` and `queryExecute()` to an SQL-aware provider. Emmet in tag markup without extra settings.
- [ ] **Commands:** copy the component dot path of a file, open the governing `Application.cfc`, toggle between a view and its controller.

### Known limits

The language server reads source files; it does not run them. So it cannot know:

- **Dynamic code:** `evaluate()`, `invoke()`, `obj[name]()`, dynamic `cfinclude` paths, and objects created by a framework's dependency injection (framework support is Phase 10).
- **Configuration that exists only on a server:** mappings, custom tag paths and datasources set in the Lucee Administrator or computed at runtime.
- **Java classes:** completion for `createObject("java", …)` and `import` needs a JVM and the server's class path, and is not part of this phase.
- **Every edge case of Lucee's parser:** the conformance tests keep ours close, but the two can still disagree on unusual code.

## Phase 3: Diagnostics, formatting and code generation

### Diagnostics and linting

- [ ] **Syntax errors** as you type, from our parser, with the conformance tests keeping them in line with what the Lucee compiler reports.
- [ ] **Semantic checks:** unknown functions and components, wrong argument counts and names, missing required arguments, unscoped or undeclared variables in functions, unreachable code, duplicate function names, invalid attribute values, functions and tags deprecated or removed in the target Lucee version.
- [ ] **Lint rules** with severities, organised in groups (correctness, best practice, style, complexity, naming, modern syntax) and configurable per project.
- [ ] **CFLint compatibility:** read `.cflintrc` and honour `cflint ignore` comments, so teams can move from [CFLint](https://github.com/cflint/CFLint) without rewriting configuration. Optionally run an installed CFLint and show its results too.
- [ ] **Quick fixes** for every rule where a fix is safe: add `var` or `local.` scope, add a missing argument, replace deprecated functions, convert `structNew()` and `arrayNew(1)` to literals, add `cfqueryparam`.
- [ ] **Workspace-wide analysis** command, plus a command-line runner that reports in SARIF and JUnit formats for CI pipelines.

### Formatting

- [ ] **Formatter** for tag markup, CFScript and embedded HTML, CSS, JavaScript and SQL: whole document, selection and format on type.
- [ ] **Project configuration file** (for example `.cfmlformat.json`) with options for indentation, brace style, spacing, keyword and scope case, attribute quoting and line width, so the whole team formats the same way.
- [ ] **Safe by default:** a whitespace-only mode, and a check that formatting never changes the parsed structure.

### Code generation

- [x] **Docblocks:** type `/**` above a component, function or property to generate a docblock with `@param` and `@return` filled from the signature, and DocBox documentation generation through CommandBox.
- [ ] **Docblock options:** configurable templates, extra tags and alignment.
- [ ] **New file templates:** component, interface, `Application.cfc`, TestBox spec, REST resource, ORM entity, custom tag.
- [ ] **Generate members:** constructor (`init`), accessors, properties from constructor arguments, `toString`-style serialisers, interface method stubs.
- [ ] **Generate from usage:** a quick fix to create a missing function in the target component, or a missing component file at the referenced dot path.
- [ ] **Dependency injection helpers:** insert a property for a component referenced in the current file.

## Phase 4: Lucee servers, running and logs

Bring the Lucee server into the editor.

### Server explorer

- [x] **CommandBox server commands:** set the Lucee version in `server.json` from the stable releases on ForgeBox (**Install Lucee Server**, **Update Lucee Server**), and start and stop the server in a terminal that shows its console output (**Start Lucee Server**, **Stop Lucee Server**).
- [ ] **Servers view** listing every server the workspace knows about:
  - **CommandBox** servers found from `server.json` files: start, stop, restart, open in browser, show status and console output.
  - **Docker** servers from `docker-compose.yml` files using the `lucee/lucee` images: start, stop, attach.
  - **Local Lucee installations** and the Lucee CLI.
  - **Remote** servers added by URL, with credentials kept in VS Code's secret storage.
- [ ] **Server profiles:** associate a workspace folder with a server, a web root and a set of path mappings, used by every feature that needs to turn a file path into a URL or a server path.
- [ ] **Project templates:** create a new project with a ready-to-run `server.json` or Docker Compose file, `Application.cfc`, a TestBox setup and a debugger configuration.
- [ ] **Dev Containers:** a published Dev Container definition with Lucee, CommandBox and the debugger installed, for one-click development environments and GitHub Codespaces.

### Running code

- [ ] **Open in browser:** open the current template at its URL on the associated server (internal Simple Browser or an external browser).
- [ ] **Run scripts:** run the current `.cfm` or `.cfs` file with the Lucee CLI or CommandBox and show the output in a terminal.
- [ ] **CFML REPL** in a VS Code terminal, through the Lucee CLI or CommandBox, with "Send selection to REPL".

### Configuration and logs

- [ ] **`.CFConfig.json` support:** JSON schema validation, completion and hover for Lucee's server configuration (datasources, mappings, caches, logging, extensions).
- [ ] **Lucee extensions:** see installed extensions on the associated server and add them to `.CFConfig.json` or `LUCEE_EXTENSIONS`.
- [ ] **Log viewer:** follow Lucee's logs (`application`, `exception`, `datasource`, `http`, `scheduler`, …) and the server console, filter by level and text, and click a stack frame to open the source line.
- [ ] **Error navigation:** turn Lucee error pages and stack traces pasted into the editor or seen in the console into links to the source.

## Phase 5: Debugging

Step debugging through Lucee's own debugger, [lucee/extension-debugger](https://github.com/lucee/extension-debugger) ([recipe](https://docs.lucee.org/recipes/step-debugger.html)), formerly luceedebug by David Rogers. It is a Debug Adapter Protocol server inside Lucee, reached over TCP (`LUCEE_DAP_PORT`, 10000 by default), so the extension does not need a debug adapter of its own: it contributes the `cfml` debug type and connects to the server with VS Code's built-in TCP adapter. The debugger has two modes:

- **Lucee extension** (Lucee 7.1 and newer): installed with `LUCEE_EXTENSIONS=org.lucee:debugger-extension`, enabled by `LUCEE_DAP_SECRET`, which the client must send when it attaches. A JRE is enough, and there is no overhead when no debugger is attached.
- **Java agent** (Lucee 6.2 and newer): enabled with `-agentlib:jdwp` and `-javaagent` JVM arguments, needs a JDK, and has no secret. It lacks function and exception breakpoints, setting variable values, console completion and output streaming.

- [ ] **Debug configuration provider:** contribute the `cfml` debug type and `launch.json` snippets, generate entries for the associated server, and validate the host, port, secret and path mappings before connecting. `launch.json` files written for luceedebug keep working.
- [ ] **Coexistence with luceedebug:** the luceedebug extension registers the same `cfml` debug type. Detect it when it is installed and explain how to keep only one of the two.
- [ ] **One-click setup:** add the debugger extension and environment variables (`LUCEE_DAP_SECRET`, `LUCEE_DAP_PORT`, `LUCEE_DAP_HOST`, which must be `0.0.0.0` inside Docker) to `server.json`, Docker Compose or `.CFConfig.json`. Generate a random secret and keep it in secret storage. For Lucee 6.2 to 7.0, set up the Java agent instead.
- [ ] **Automatic path mapping** between workspace paths and server paths (the debugger's `pathTransforms`), worked out from `server.json`, Docker volume mounts and the server profile.
- [ ] **Breakpoints:** line, conditional, function and exception breakpoints, and `breakpoint()` calls in code (Lucee 7.1 and newer). The debugger does not document logpoints, hit-count breakpoints or `.cfs` files: we will test them and contribute what is missing to Lucee.
- [ ] **Inspection:** call stack, variables by scope, watch expressions, hover evaluation, setting variable values, and a debug console with completion.
- [ ] **Output:** stream the server's console output to the Debug Console.
- [ ] **Debug from anywhere:** start debugging from the server explorer, from a TestBox spec, or with "Debug current page", which attaches and then opens the page in a browser.
- [ ] **Diagnostics:** a command that checks the connection and reports why breakpoints are not hit (wrong path mapping, debugger not installed, file not yet compiled).

## Phase 6: Testing with TestBox

First-class support for [TestBox](https://www.ortussolutions.com/products/testbox), the standard CFML testing framework.

- [ ] **Test discovery** from source: BDD suites (`describe`, `it`, `feature`, `scenario`, `given`, `when`, `then`) and xUnit test functions, shown in the VS Code Test Explorer without running anything.
- [ ] **Run tests** at every level: project, folder, bundle, suite, single spec. Through the TestBox HTTP runner on the associated server or through `box testbox run`, with the JSON reporter.
- [ ] **Results in the editor:** pass and fail markers in the gutter, failure messages and expected versus actual values inline, and stack traces linked to the source.
- [ ] **Re-run failed tests,** run tests by label, and watch mode that re-runs affected tests on save.
- [ ] **Debug a test:** attach the step debugger and run the selected spec.
- [ ] **Coverage:** show line coverage from TestBox's coverage report in the editor and in VS Code's coverage view.
- [ ] **TestBox completion and docs:** matchers (`expect().toBe…`), assertions, lifecycle methods and mocking (MockBox) in spec files.
- [ ] **Test generation:** create a spec for the current component with a stub per public function.

## Phase 7: Refactoring and security analysis

### Refactoring

All refactorings show a preview of every change before it is applied, and can be undone in one step.

- [ ] **Rename** local variables, arguments, functions, properties and components across the whole project, including dot-path strings, `extends`, `createObject` calls and the file name.
- [ ] **Move or rename a component file** and update every dot path that refers to it.
- [ ] **Extract** a function, a local variable or a component; **inline** a variable.
- [ ] **Change signature:** add, remove or reorder arguments and update every call.
- [ ] **Convert** a tag-based component or template to CFScript, and back where possible.
- [ ] **Modernise syntax:** legacy constructs to modern equivalents (literals, member functions, `queryExecute()`), one quick fix at a time or across the project.

### Security analysis

A data-flow analysis that follows untrusted input (`url`, `form`, `cgi`, `cookie`, request bodies) through the code to dangerous sinks. It runs offline, on the source files, both in the editor and in CI.

- [ ] **SQL injection:** variables in `<cfquery>` and `queryExecute()` SQL that are not passed as parameters, with a quick fix that converts them to `cfqueryparam` or query parameters.
- [ ] **Cross-site scripting:** untrusted values written to HTML, attributes, JavaScript or URLs without the matching `encodeFor…()` function, with a quick fix that adds it.
- [ ] **Cross-site request forgery:** state-changing form handlers without `csrfGenerateToken()` and `csrfVerifyToken()`.
- [ ] **Path traversal and file uploads:** file and directory functions built from user input; uploads without type checks or with uploads into the web root.
- [ ] **Code injection:** `evaluate()`, `iif()`, `precisionEvaluate()` and dynamic `cfinclude` with user input.
- [ ] **Other risky patterns:** hard-coded passwords and keys, open redirects, `cfdump` and debug output left in code, insecure cookie settings in `Application.cfc`, outdated hashing algorithms, unsafe deserialisation.
- [ ] **Security report view** for the whole workspace, grouped by severity and rule, with an explanation and a recommended fix per finding, and export to SARIF for GitHub code scanning.
- [ ] **Suppression with justification** comments, so reviewed findings stay closed.

## Phase 8: Profiling and performance

Use Lucee's built-in instrumentation to show where time and memory go, next to the code.

- [ ] **Per-line timings:** turn on Lucee's [ExecutionLog](https://docs.lucee.org/recipes/execution-log.html) on a development server, collect the results and show execution time and counts as editor decorations and a heat map. Clear warnings that ExecutionLog is for development only.
- [ ] **Request profile view:** templates, queries and timers of the last requests, from Lucee's debugging output and metrics ([monitoring](https://docs.lucee.org/recipes/monitoring-debugging.html)): slowest templates, slowest and most repeated queries, query rows, and scope usage.
- [ ] **Java Flight Recorder:** start and stop recordings on Lucee versions that support it and show a CFML-aware summary ([JFR support](https://docs.lucee.org/recipes/jfr-support.html)), safe for production use.
- [ ] **Threads and memory:** capture thread dumps (`LogAllThreads()`) and heap dumps on demand and show a summary of stuck requests, thread states and the largest objects.
- [ ] **Static performance hints:** queries inside loops, `select *`, missing query caching on repeated lookups, string concatenation in loops, unbounded `cfthread` creation.

## Phase 9: Data, services and deployment

### Datasources and SQL

- [ ] **Datasource explorer:** datasources from `.CFConfig.json` and the associated server, with their schemas, tables, columns, views and procedures.
- [ ] **Schema-aware SQL:** completion and validation of table and column names inside `<cfquery>` and `queryExecute()`, once a datasource is associated with the query.
- [ ] **Run a query** from the editor against a development datasource and see the results in a grid, with `cfqueryparam` values prompted for.
- [ ] **Generate code from a table:** an ORM entity, a data-access component or CRUD templates.
- [ ] **ORM support:** completion and validation for `persistent="true"` components, mapping attributes, relationships and HQL.

### Services

- [ ] **REST browser:** list the REST services the project defines (components with `rest="true"`, `restPath` and `httpMethod`) and the ones registered on the server, and send test requests to them.
- [ ] **Remote and web-service components:** list `access="remote"` functions and call them from the editor.
- [ ] **Scheduled tasks and event gateways:** view and manage those defined in `.CFConfig.json` or on the associated server.

### Remote development and deployment

- [ ] **Remote development** through VS Code's Remote-SSH, WSL, Dev Containers and Codespaces support, tested and documented for Lucee projects.
- [ ] **File sync and deployment:** upload changed files to a server over SFTP or FTPS on save or on command, with per-profile include and exclude rules and a dry-run preview.
- [ ] **Remote file browser** for the server's web root over SFTP, for cases where the code is not in a local workspace.
- [ ] **Deployment checks:** before deploying, run diagnostics and security analysis and warn about debug output, `cfdump` calls and development settings.

### Packages

- [ ] **`box.json` support:** schema validation, completion, and commands to install, update and remove [ForgeBox](https://www.forgebox.io/) packages through CommandBox.
- [ ] **Package-aware indexing:** completion and navigation into installed modules and libraries.

## Phase 10: Beyond the editor

Features that go further than a traditional CFML IDE.

- [ ] **Framework support:** ColdBox and WireBox (injection DSLs, handlers, events, routes), FW/1 (controllers, views, layouts) and other popular frameworks as optional add-ons.
- [ ] **Lucee upgrade assistant:** scan a project for breaking changes between the Lucee version in use and a target version (removed functions, changed defaults, features moved to extensions) and offer fixes.
- [ ] **AI tooling:** Language Model Tools and an MCP server that give AI assistants accurate CFML context from our language server (symbols, definitions, diagnostics, documentation), plus agent tools to run tests and read logs.
- [ ] **Code map and metrics:** dependency graphs between components, complexity and size metrics, unused-code reports.
- [ ] **Other editors:** publish the CFML language server on its own and document how to connect Neovim, Sublime Text, Zed and other LSP clients to it.
- [ ] **Localisation** of the extension's user interface.

## Supported Lucee versions

- **Highlighting, snippets and hover documentation** work without a server. Snippets and hover documentation follow the Lucee version in `server.json`, or the latest Lucee when there isn't one.
- **Code intelligence** (Phases 2, 3 and 7) works without a server. Like snippets, it follows the Lucee version in `server.json`.
- **Server features** target the Lucee releases that are supported when each phase ships, starting with Lucee 6.2 (LTS) and 7.x. Features that depend on a specific release say so in the documentation: for example, the extension-based step debugger needs Lucee 7.1 or newer, and the Java-agent debugger needs 6.2 or newer.
- Lucee versions that have reached end of life are supported on a best-effort basis.

## Out of scope

- **A CFML engine of our own.** The extension runs code on Lucee; it does not interpret CFML itself.
- **Proprietary or closed protocols.** Server access goes through open tools and documented interfaces: CommandBox, Docker, the Lucee CLI, `.CFConfig.json`, the Debug Adapter Protocol, SFTP and HTTP.
- **Production server administration.** Server features are for development and test environments. Use the Lucee Administrator or your infrastructure tooling for production.
- **Engine-specific features of other CFML engines.** Code that runs on other engines is highlighted and understood where the language is shared, but their engine-specific tags, functions and server tools are not a goal.
