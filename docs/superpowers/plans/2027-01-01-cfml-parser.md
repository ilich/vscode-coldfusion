# CFML Parser Implementation Plan (pull request 1 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An editor-first CFML parser in TypeScript (error tolerant, incremental, lossless, exact ranges) with Lucee tag data, conformance tests against Lucee's `astFromString()`, and benchmark and corpus tooling. No user-visible change yet; pull request 2 (the language server) uses it.

**Architecture:** `src/parser/` is a dependency-free parser: one shared cursor (`ParserContext`) that every sub-parser consumes text through, so every character lands in exactly one token; three mutually recursive sub-parsers (expressions, script statements, templates); an incremental `reparse`. Lucee's behaviour comes from `docs/parser/lucee-behaviour/`; Lucee's own output comes from goldens generated offline by a developer script that runs a Lucee jar.

**Tech Stack:** TypeScript 7 (strict, `tsc` to `out/`, CommonJS `module: node16`), `node:test` + `node:assert/strict` for parser tests run on the compiled output, Node 24 type-stripped `.mts` scripts, Java (developer machine only) for goldens.

**Spec:** `docs/superpowers/specs/2027-01-01-cfml-parser-and-language-server-design.md`. Lucee behaviour: `docs/parser/lucee-behaviour/01-tags.md`, `02-script-statements.md`, `03-expressions.md`, `04-ast-format.md` (cited below as 01…04 §n).

## Global Constraints

- **Clean room:** never open, read or translate Lucee's Java source (the `lucee-src` checkout in the scratchpad or GitHub). Work from the behaviour documents, Lucee's documented behaviour, the goldens and the tests. If a document is wrong, fix the document first, from Lucee's observed behaviour (Task 1's probe).
- The parser **never throws** and never hangs, on any input.
- **Never flag code Lucee runs.** When unsure whether something is an error, don't report it.
- Offsets are UTF-16 code units (JavaScript string indices); every range is `[start, end)`.
- `src/parser/**` imports nothing from `vscode` and no Node built-ins (tests may use `node:fs`).
- pnpm, Node 24, TypeScript 7 strict, oxlint (`--deny-warnings`), oxfmt. `pnpm run check` and `pnpm test` pass after every task.
- Unit tests never touch the network and never need Java.
- `scripts/*.mts`: erasable TypeScript only, `import type` for types, `.mts` extensions in relative imports.
- Follow the existing code style of `src/` (4-space indent, double quotes, JSDoc comments on exports).
- Commits: Conventional Commits, lowercase subject, header ≤ 100 characters, never `--no-verify`. Scope `parser` for parser code, `docs` for the Lucee docs sync.
- Accept the newest Lucee 7 syntax for every file; no version option in the parser.
- Unknown tags (custom tags, extension tags) are never a syntax error.
- Performance targets: full parse of a 2,000-line file < 20 ms, of a 20,000-line file < 200 ms, incremental re-parse after one keystroke < 5 ms.

## Review Focus

1. **CRLF line endings and a UTF-8 BOM (U+FEFF) at the start:** ranges, line index and round-trip must be exact; `\r\n` counts as one line break for the statement-ending newline rule. Test in Task 3 (line index) and Task 7 (whole files).
2. **Characters outside the BMP (emoji) in strings, comments and text:** offsets are UTF-16, so an emoji is 2 units; nothing splits a surrogate pair into two tokens. Test in Task 3.
3. **Very deep nesting** (10,000 nested `(`, `[`, `{` or CFML tags): no stack overflow. The parser stops nesting at a depth limit, reports `tooDeep` once and skips the rest of the construct. Test in Task 7.
4. **Garbage and huge inputs** (random bytes, a minified 1 MB single line, a file that is one unclosed string): linear time, finishes, round-trips. Test in Task 7 (random bytes, unclosed) and Task 10 (1 MB line in the benchmark).
5. **Mixed-case keywords and tags** (`<CFOUTPUT>`, `<CfIf>`, `FUNCTION`, `Return`, `AND`, `Eq`): parsed exactly like lower case, with names normalised to lower case in the tree. Tests in Tasks 4, 5 and 6.

---

## Execution order

```text
Task 1 (Lucee probe, goldens tool, doc answers) ─┐
Task 2 (tag data sync) ──────────────────────────┤ parallel
Task 3 (parser core) ────────────────────────────┘
        │
        ├── Task 4 (expressions) ─┐
        ├── Task 5 (statements) ──┤ parallel, after Task 3; Task 4–6 each read Task 1's doc answers when ready
        └── Task 6 (templates) ───┘
                    │
                  Task 7 (integration and recovery)
                    │
        ┌───────────┴────────────┐
  Task 8 (conformance)     Task 9 (incremental)      parallel (Task 8 also needs Task 1)
                                 │
                           Task 10 (benchmark and corpus)
                                 │
                           Task 11 (docs and wrap-up)
```

Tasks 4, 5 and 6 edit different files; each replaces one stub that Task 3 creates. If one of them needs a change to a shared file from Task 3 (`ast.ts`, `tokens.ts`, `context.ts`), it adds fields or kinds only (never renames or removes), and says so in its report.

## File structure

| File | Responsibility | Task |
| --- | --- | --- |
| `scripts/lucee-ast/AstDump.java` | Java program: runs `astFromString` in Lucee's script engine, prints JSON per input file | 1 |
| `scripts/lucee-ast.mts` | Downloads and verifies the Lucee jars, compiles `AstDump.java`, runs it (`--probe`, `--goldens`) | 1 |
| `scripts/download-lucee-docs.mts` (modify) | Also downloads `core-base.tld` at a pinned Lucee commit | 2 |
| `scripts/lucee-tld.mts` | Reads tag facts out of `core-base.tld` | 2 |
| `scripts/lucee-docs.mts`, `scripts/sync-lucee-docs.mts` (modify) | Add `tagSyntax` to the tags in `resources/docs/lucee.json` | 2 |
| `src/docs/docsFile.ts` (modify) | `TagSyntax` type on `DocEntry` | 2 |
| `src/parser/ast.ts` | Every node type | 3 |
| `src/parser/tokens.ts` | `Token`, `TokenKind` | 3 |
| `src/parser/errors.ts` | `SyntaxError`, `ErrorCode` | 3 |
| `src/parser/lineIndex.ts` | Offset ↔ line/character | 3 |
| `src/parser/context.ts` | `ParserContext`: cursor, tokens, errors, backtracking, recovery, depth guard | 3 |
| `src/parser/tagData.ts` | `TagSyntaxTable`, `tagTableFromDocs()` | 3 |
| `src/parser/index.ts` | `parse()`, `sourceKindFor()`, `reparse()` (stub until Task 9), re-exports | 3 |
| `src/parser/expressions.ts` | Expression parser | stub 3, real 4 |
| `src/parser/statements.ts` | Script statement parser | stub 3, real 5 |
| `src/parser/template.ts` | Template and tag parser | stub 3, real 6 |
| `src/parser/walk.ts` | `children(node)`, `walk(node, visit)` | 3 |
| `src/parser/incremental.ts` | Region reuse for `reparse()` | 9 |
| `src/parser/test/helpers.ts` | `TEST_TAGS`, `parseText()`, `checkInvariants()`, `dump()` | 3 |
| `src/parser/test/*.test.ts` | Parser tests (`node:test`) | 3–9 |
| `src/parser/test/luceeShape.ts` | Adapter: our tree → Lucee's AST shape, normaliser | 8 |
| `resources/test/parser/conformance/` | Fixture files, `*.lucee.json` goldens, `LUCEE_VERSION`, `known-differences.json` | 8 |
| `docs/parser/deviations.md` | Where we deliberately differ from Lucee, and why | 4–8 |
| `scripts/parser-bench.mts` | Benchmark against the performance targets | 10 |
| `scripts/parser-corpus.mts` | Fetch open-source CFML into `vendor/corpus/`, run the parser over it | 10 |

Test command for parser tests, added in Task 3: `pnpm run test:parser` = `tsc -p ./ && node --test "out/parser/test/**/*.test.js"`. `pnpm test` becomes `pnpm run test:unit && pnpm run test:parser && pnpm run test:vscode`. The VS Code test glob (`out/test/**`) doesn't pick up `out/parser/test/`.

---

### Task 1: Lucee probe, goldens tool, and answers to the open questions

**Files:**
- Create: `scripts/lucee-ast/AstDump.java`, `scripts/lucee-ast.mts`
- Modify: `package.json` (scripts `lucee:probe`, `conformance:goldens`), `docs/parser/lucee-behaviour/01-tags.md` … `04-ast-format.md` (open-questions sections and any rule the answers change), `CONTRIBUTING.md` (new section "Lucee parse trees")

**Interfaces:**
- Consumes: nothing.
- Produces: `node scripts/lucee-ast.mts --probe <code> [--mode tag|script]` prints Lucee's AST JSON; `node scripts/lucee-ast.mts --goldens <dir>` writes `<file>.lucee.json` next to every `*.cfm`, `*.cfc`, `*.cfs` in `<dir>` and writes `<dir>/LUCEE_VERSION`. Task 8 uses `--goldens resources/test/parser/conformance`.

Known working setup (from the design): Lucee light jar `https://cdn.lucee.org/lucee-light-7.1.2.195.jar`, SHA-256 `b8800b152df85f61118b6475d83b5dc552f26880843c3a4c2a70af4c44452f17`; from Maven Central `jakarta.servlet:jakarta.servlet-api:6.0.0`, `jakarta.servlet.jsp:jakarta.servlet.jsp-api:3.1.1`, `jakarta.el:jakarta.el-api:5.0.1` (verify against Maven's `.sha1`). Files go in `vendor/lucee/` (git-ignored). Lucee's server folder goes in `vendor/lucee/base` via `-Dlucee.base.dir`. `AstDump` creates `lucee.runtime.script.CFMLScriptEngineFactory` directly (the `ServiceLoader` route fails), reads each file as UTF-8, and evaluates `serializeJSON(astFromString(src, mode))` with `src` and `mode` passed through engine bindings. Mode: `script` for `.cfs`; for `.cfc`, `script` when the file starts (after whitespace and comments) with `component`, `interface` or `abstract`/`final component`, else `tag`; `tag` otherwise. It writes one JSON object per file: `{"file": …, "ast": …}` or `{"file": …, "error": message}`. It never touches CommandBox or opens a port.

- [ ] **Step 1: Write `AstDump.java` and `lucee-ast.mts`**, with `--probe` and `--goldens`. `lucee-ast.mts` downloads only when the jars are missing or fail their checksum, compiles with `javac` into `vendor/lucee/classes/` when the class is older than the source, and fails with a clear message when `java` or `javac` is missing.
- [ ] **Step 2: Verify the probe.** Run `node scripts/lucee-ast.mts --probe "x = 1 + 2;" --mode script`. Expected: JSON containing `"type":"Program"`, `"operator":"PLUS"`, `"sourceType":"script"`.
- [ ] **Step 3: Answer every open question** in the four documents (01 §8, 02 §8, 03 §8, 04 §9) that a probe can settle. Examples: the default of `handleUnquotedAttrValueAsString` and `dotNotationUpperCase` (root metadata), letter case of `CFMLTag.name`/callee/struct keys, `property name="x"` without `;` before `}`, comma expressions in `for`, `function() return 1;` closures, `var` at page level, empty input, column numbering on line 2+, catch parameter shapes, `else;`, `a ? .5 : 1`. For each, probe, then edit the document: replace the open question with the observed answer and the probe input, and correct any rule it contradicts. Questions a probe can't settle stay open, marked "not testable with astFromString".
- [ ] **Step 4: Document** in `CONTRIBUTING.md`: what the scripts do, that they need Java and download about 25 MB, that they never touch CommandBox, and that only developers run them.
- [ ] **Step 5: Check and commit.** Run `pnpm run check`. Commit `feat(parser): add lucee parse tree probe and goldens script` and, separately, `docs(parser): answer open questions with lucee 7.1.2.195`.

### Task 2: Tag data from Lucee's tag library

**Files:**
- Modify: `scripts/download-lucee-docs.mts`, `scripts/download-lucee-docs.test.mts`, `scripts/lucee-docs.mts`, `scripts/sync-lucee-docs.mts`, `scripts/lucee-docs.test.mts`, `src/docs/docsFile.ts`, `resources/docs/lucee.json` (regenerated), `CONTRIBUTING.md` ("Syncing with the Lucee docs")
- Create: `scripts/lucee-tld.mts`

**Interfaces:**
- Consumes: nothing.
- Produces, in `src/docs/docsFile.ts`:

```ts
/** From Lucee's core-base.tld. Only on tags defined there. */
export interface TagSyntax {
    /** <body-content>: empty, free, must or tagdependent. */
    bodyContent: "empty" | "free" | "must" | "tagdependent";
    /** <script><type>: how the tag can be written in CFScript. Omitted when it can't. */
    script?: "single" | "multiple";
    /** For script "single": the attribute the single value fills, e.g. "template" for include. */
    scriptAttribute?: string;
    /** The body is CFScript (cfscript). */
    scriptBody?: boolean;
    /** The tag's attribute is one expression (cfset, cfif, cfreturn …), not name=value pairs. */
    expressionAttribute?: boolean;
}
// DocEntry gains: tagSyntax?: TagSyntax;   (tags only)
```

Which TLD fields map to which property: 01 §5 and 02 §5 (the 70-row script table). `expressionAttribute` is the TLD's "noname"/single-expression attribute type as 01 §4 describes for `cfset`, `cfif`, `cfreturn`. `core-base.tld` comes from `https://raw.githubusercontent.com/lucee/Lucee/9276b4487bb16f2d8743f16e4cc470e66ed19ba1/core/src/main/java/resource/tld/core-base.tld`, saved as `vendor/lucee-docs/core-base.tld` after the docs are extracted (extraction clears the folder); its SHA-1 is added to the docs source description the sync prints and stores (`source` in `lucee.json`). Reading the TLD is data, not code: this is allowed under the clean-room rule.

- [ ] **Step 1: Write failing tests** in `scripts/lucee-docs.test.mts`: `tldTagSyntax()` on a hand-written TLD fragment with four tags returns `{cfset: {bodyContent:"empty", expressionAttribute:true}, cfinclude: {bodyContent:"empty", script:"single", scriptAttribute:"template"}, cflock: {bodyContent:"must", script:"multiple"}, cfscript: {bodyContent:"must", scriptBody:true}}`; `buildDocsFile(docs, source, tld)` puts `tagSyntax` on matching tags only and leaves others without it. In `download-lucee-docs.test.mts`: the `--zip` path with a local TLD file (new option `--tld <file>`) writes both, without network.
- [ ] **Step 2: Run** `pnpm run test:unit`. Expected: the new tests fail.
- [ ] **Step 3: Implement** `tldTagSyntax(xml: string): Map<string, TagSyntax>` in `scripts/lucee-tld.mts` (a small tolerant reader for the TLD's `<tag>` elements; no XML library), the download of the TLD, and the sync option.
- [ ] **Step 4: Run** `pnpm run test:unit`. Expected: PASS.
- [ ] **Step 5: Regenerate** with `pnpm run download:lucee-docs && pnpm run sync:lucee-docs`. Check: `cflock` has `tagSyntax.script === "multiple"`, `cfmail` (extension) has no `tagSyntax`. Run `pnpm run check && pnpm test`.
- [ ] **Step 6: Commit** `feat(docs): add lucee tag syntax from core-base.tld`, and the regenerated file as `chore(docs): sync with the lucee docs of <date>` naming the docs date and SHA-1 and the TLD commit, as CLAUDE.md requires.

### Task 3: Parser core

**Files:**
- Create: `src/parser/ast.ts`, `tokens.ts`, `errors.ts`, `lineIndex.ts`, `context.ts`, `tagData.ts`, `walk.ts`, `index.ts`, stubs `expressions.ts`, `statements.ts`, `template.ts`, `src/parser/test/helpers.ts`, `src/parser/test/core.test.ts`
- Modify: `package.json` (`test:parser`, `test`), `.oxlintrc.json` (no change expected; add an override only if `node:test` globals need it)

**Interfaces:**
- Consumes: `DocsFile`, `TagSyntax` from `src/docs/docsFile.ts` (Task 2 adds `TagSyntax`; until it lands, declare the identical interface in `tagData.ts` and switch to the import when Task 2 is merged).
- Produces — every later task relies on these names:

```ts
// tokens.ts
export type TokenKind =
    | "whitespace" | "newline" | "lineComment" | "blockComment" | "docComment" | "cfmlComment"
    | "text" | "identifier" | "keyword" | "number" | "stringQuote" | "stringText" | "hash"
    | "operator" | "punctuation" | "tagOpen" | "tagClose" | "attributeName" | "unquotedValue" | "error";
export interface Token { kind: TokenKind; start: number; end: number }

// errors.ts
export type ErrorCode = "expected" | "unexpected" | "unclosed" | "mismatchedEndTag" | "strayEndTag" | "tooDeep";
export interface SyntaxError { code: ErrorCode; message: string; start: number; end: number }

// lineIndex.ts
export class LineIndex {
    constructor(text: string);
    positionAt(offset: number): { line: number; character: number };   // 0-based; \r\n, \n, \r are line breaks
    offsetAt(line: number, character: number): number;
    get lineCount(): number;
}

// tagData.ts
export type TagSyntaxTable = ReadonlyMap<string, TagSyntax>;            // key: lower-case "cfhttp"
export function tagTableFromDocs(docs: DocsFile): TagSyntaxTable;
// Tags without tagSyntax get { bodyContent } from the docs body: none→"empty", optional→"free", required→"must".

// index.ts
export type SourceKind = "template" | "component" | "script";
export interface ParseOptions { tags: TagSyntaxTable; unquotedAttributeAsString?: boolean /* default true */ }
export interface ParseResult {
    text: string; kind: SourceKind; root: SourceFile; tokens: Token[]; errors: SyntaxError[]; lineIndex: LineIndex;
}
export function parse(text: string, kind: SourceKind, options: ParseOptions): ParseResult;
export function sourceKindFor(fileName: string, text: string): SourceKind;  // 01 §4.16, 01 §4 (.cfs)
export interface TextChange { start: number; end: number; text: string }     // offsets in the old text
export function reparse(previous: ParseResult, changes: readonly TextChange[], options: ParseOptions): ParseResult;
// Task 3: reparse applies the changes and calls parse(); Task 9 makes it incremental.

// walk.ts
export function children(node: Node): Node[];            // in source order
export function walk(node: Node, visit: (node: Node, parent: Node | undefined) => void | false): void;

// context.ts — the only way sub-parsers consume text
export interface Mark { readonly pos: number; readonly tokens: number; readonly errors: number }
export interface ContextFlags {
    hashes: boolean;        // #…# is live in template text (01 §4, hashes)
    inComponent: boolean; inFunction: boolean; inTagAttribute: boolean; inHash: boolean;
}
export class ParserContext {
    constructor(text: string, options: Required<ParseOptions>, start?: number, end?: number);
    readonly text: string; readonly end: number; readonly tags: TagSyntaxTable;
    readonly tokens: Token[]; readonly errors: SyntaxError[];
    pos: number; flags: ContextFlags;
    get eof(): boolean;
    peek(offset?: number): string;                          // "" past end
    at(s: string): boolean;                                 // case-insensitive match at pos
    atWord(word: string): boolean;                          // case-insensitive, followed by a non-identifier character
    identifierLength(): number;                             // length of the identifier at pos (03 §2), 0 if none
    take(kind: TokenKind, length: number): Token;           // consume `length` characters as one token
    skipTrivia(mode: "script" | "tag"): { newline: boolean }; // whitespace and comments as tokens; reports a line break
    mark(): Mark; reset(mark: Mark): void;                  // backtracking: restores pos, tokens, errors
    error(code: ErrorCode, message: string, start: number, end: number): void; // at most one per recovery
    missing(expected: string): Missing;                     // zero-width node at pos, reports "expected <x>"
    recover(stop: (ctx: ParserContext) => boolean): ErrorNode | undefined; // consume "error" tokens until stop or end
    nest<T>(parse: () => T, tooDeep: () => T): T;           // depth limit 500; on overflow reports tooDeep once
    withFlags<T>(flags: Partial<ContextFlags>, parse: () => T): T;
}

// Entry points the stubs export and Tasks 4–6 implement (they call each other):
// expressions.ts
export interface ExpressionStops { tagEnd?: boolean /* > ends it (tag attribute) */; hashEnd?: boolean /* # ends it */ }
export function parseExpression(ctx: ParserContext, stops?: ExpressionStops): Expression;
// statements.ts
export function parseScript(ctx: ParserContext, until: "end" | "}" | "</cfscript>"): Statement[];
export function parseBlock(ctx: ParserContext): Block;                              // { … }
export function parseFunctionRest(ctx: ParserContext, start: number): FunctionExpression; // after `function`, for closures
export function parseComponentBody(ctx: ParserContext, start: number): ComponentDeclaration; // after `component`, inline
// template.ts
export function parseTemplate(ctx: ParserContext, until: (ctx: ParserContext) => boolean): TemplateNode[];
```

The node types in `ast.ts`. Every node has `kind`, `start`, `end`; children are fields in source order; names of tags and keywords are lower-case in the tree; operator names are Lucee's AST operator names from 04 §4 (`PLUS`, `CONCAT`, `EQ`, `STRICT_EQ`, `AND`, `ELVIS`, `PLUS_ASSIGN` …), so the conformance adapter maps them one to one.

| Kind | Fields |
| --- | --- |
| `TemplateFile` | `body: TemplateNode[]` |
| `ScriptFile` | `body: Statement[]` |
| `Text` | — (the range is the text) |
| `Comment` | — (`<!--- --->`, nested comments inside it) |
| `Output` | `expression: Expression` (`#…#` in live template text) |
| `Tag` | `name: string`, `nameStart`, `nameEnd`, `attributes: Attribute[]`, `expression?: Expression` (expression-attribute tags), `selfClosing: boolean`, `body?: TemplateNode[]`, `script?: Statement[]` (cfscript), `endTag?: EndTag`, `implicitEnd: boolean` |
| `EndTag` | `name`, `nameStart`, `nameEnd` |
| `Attribute` | `name: string`, `nameStart`, `nameEnd`, `value?: Expression \| UnquotedValue`, `implicit: boolean` (shorthand property/param names) |
| `UnquotedValue` | `text: string` |
| `TagIsland` | `body: TemplateNode[]` (three backticks in script) |
| `Block` | `body: Statement[]` |
| `ExpressionStatement` | `expression` |
| `VarStatement` | `target: Expression`, `value?: Expression` |
| `If` | `test`, `consequent: Statement`, `alternate?: Statement` |
| `While` / `DoWhile` | `test`, `body: Statement`, `label?: string` |
| `For` | `init?`, `test?`, `update?`, `body`, `label?` |
| `ForIn` | `declaresVar: boolean`, `variable: Expression`, `iterable: Expression`, `body`, `label?` |
| `Switch` | `discriminant`, `cases: SwitchCase[]`; `SwitchCase`: `test?: Expression` (absent = default), `body: Statement[]` |
| `Try` | `block: Block`, `handlers: Catch[]`, `finalizer?: Block`; `Catch`: `type?: string`, `typeStart?`, `variable: Identifier \| Missing`, `body: Block` |
| `Return` / `Break` / `Continue` | `argument?` / `label?` |
| `Import` | `path: string`, `pathStart`, `pathEnd` |
| `FunctionDeclaration` | `name: Identifier \| Missing`, `access?: string`, `modifiers: string[]`, `returnType?: TypeName`, `params: Parameter[]`, `attributes: Attribute[]`, `body?: Block`, `docComment?: DocComment` |
| `Parameter` | `name: Identifier \| Missing`, `required: boolean`, `type?: TypeName`, `default?: Expression`, `attributes: Attribute[]` |
| `TypeName` | `text: string` |
| `DocComment` | `text: string` (the raw `/** … */`) |
| `ComponentDeclaration` | `keyword: "component" \| "interface"`, `modifiers: string[]`, `attributes: Attribute[]`, `body: Block`, `docComment?` |
| `StaticBlock` | `body: Block` |
| `ScriptTag` | `name: string` (without `cf`), `form: "statement" \| "call"`, `attributes: Attribute[]`, `arguments?: Argument[]` (call form), `body?: Block`, `docComment?` (covers `property`, `param`, `lock`, `http`, `include`, `abort`, `throw` …) |
| `Identifier` | `name: string` (as written) |
| `StringLiteral` | `quote: "\"" \| "'"`, `parts: (StringText \| Interpolation)[]`; `StringText`: `value: string` (doubled quotes and `##` unescaped); `Interpolation`: `expression: Expression` |
| `NumberLiteral` | `raw: string` |
| `BooleanLiteral` / `NullLiteral` | `value: boolean` / — |
| `ArrayLiteral` | `elements: Expression[]` |
| `StructLiteral` | `ordered: boolean`, `properties: StructProperty[]`; `StructProperty`: `key: Expression`, `separator?: ":" \| "="`, `value?: Expression` (absent = `{x}` shorthand) |
| `Member` | `object`, `property: Identifier \| Missing`, `optional: boolean` |
| `Index` | `object`, `index: Expression`, `optional: boolean` |
| `Call` | `callee`, `arguments: Argument[]`; `Argument`: `name?: string`, `nameStart?`, `separator?: "=" \| ":"`, `value: Expression` |
| `StaticAccess` | `object: Expression`, `member: Identifier \| Missing` |
| `New` | `prefix?: "java" \| "cfml"`, `target: Expression`, `arguments: Argument[]`, `component?: ComponentDeclaration` |
| `Unary` / `Update` | `operator`, `operand` / `operator: "++" \| "--"`, `prefix: boolean`, `operand` |
| `Binary` | `operator`, `left`, `right` |
| `Assignment` | `operator`, `target`, `value` |
| `Conditional` | `test`, `consequent`, `alternate` |
| `FunctionExpression` | same fields as `FunctionDeclaration` minus `name` and `docComment` |
| `ArrowFunction` | `params: Parameter[]`, `body: Block \| Expression` |
| `Paren` | `expression` |
| `Missing` | `expected: string` (zero width) |
| `ErrorNode` | — (skipped text) |

`Expression`, `Statement`, `TemplateNode`, `SourceFile` (`TemplateFile | ScriptFile`) and `Node` are unions of the above. `index.ts` re-exports everything.

`TEST_TAGS` in `helpers.ts`: a `TagSyntaxTable` for the tags the tests use, with facts filled in from 01 §5 and 02 §5: `cfoutput cfset cfif cfelseif cfelse cfscript cfquery cfqueryparam cfloop cffunction cfargument cfcomponent cfinterface cfproperty cfreturn cfinclude cflock cfhttp cfhttpparam cfthrow cfrethrow cfabort cfparam cfsavecontent cfdump cftry cfcatch cffinally cfswitch cfcase cfdefaultcase cfimport cfprocessingdirective cfsilent cfbreak cfcontinue cfwhile cfthread cftransaction cflocation cfsetting cfexit cfheader cfcontent`. Also `parseText(text, kind = "template")` (uses `TEST_TAGS`, runs `checkInvariants`, returns the result), `checkInvariants(result)` (throws an `AssertionError` when: tokens are not contiguous from 0 to `text.length`; any node's range lies outside its parent's; children overlap or are out of order; `Missing` isn't zero width; an error's range lies outside the text), and `dump(node)` (a compact S-expression of kinds and key fields for readable assertions, e.g. `(Binary PLUS (Identifier a) (NumberLiteral 1))`).

- [ ] **Step 1: Write failing tests** in `core.test.ts`: `LineIndex` on `"a\r\nb\nc\rd"` (lines 0–3; `positionAt(3)` is `{line:1, character:0}`; `offsetAt(3,1)` is 9), on a BOM-prefixed text (the BOM is character 0), and on `"😀x"` (`positionAt(2)` is `{line:0, character:2}`); `ParserContext.take` and `skipTrivia` produce contiguous tokens; `mark`/`reset` truncate tokens and errors; `error` reports once until `recover` has consumed something; `nest` at depth 501 reports `tooDeep` once; `sourceKindFor("a.cfs", "")` is `"script"`, `sourceKindFor("a.cfc", "/** x */ component {}")` is `"component"`, `sourceKindFor("a.cfc", "<cfcomponent>")` is `"template"`, `sourceKindFor("a.cfm", "component {}")` is `"template"`; `parse("", "template", …)` returns an empty `TemplateFile` with no errors; `tagTableFromDocs` maps body none/optional/required.
- [ ] **Step 2: Run** `pnpm run test:parser`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the modules above. The stubs consume the rest of their region as one `Text` node (template) or one `ErrorNode` (script, expression) without reporting an error, so `parse()` already round-trips every input.
- [ ] **Step 4: Run** `pnpm run test:parser`, then `pnpm run check && pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(parser): add parser core, tree types and test harness`.

### Task 4: Expressions

**Files:**
- Modify: `src/parser/expressions.ts` (replace the stub)
- Create: `src/parser/test/expressions.test.ts`; append to `docs/parser/deviations.md` (create if missing)

**Interfaces:**
- Consumes: Task 3's `ParserContext`, node types, `parseFunctionRest`, `parseComponentBody` (stubs until Task 5 lands; test closures with bodies in Task 7).
- Produces: `parseExpression(ctx, stops?)` as declared in Task 3. It stops without consuming at anything that can't continue an expression; it never consumes a statement terminator.

Follow 03 entirely: the precedence table (03 §3), lexical rules (03 §2), interpolation (03 §6), where an expression ends for each caller (03 §5.22, honouring `stops`), the newline rules (a `(` on a new line doesn't call; `a\n-1` is `a - 1`). Recovery: a missing operand becomes `Missing`; an unclosed `(`/`[`/`{` ends at the stop that the caller is waiting for with one `unclosed` error; an unclosed string ends at the line break in script and at the end of the region in a tag attribute, with one error (check against 03 §6 for what Lucee allows across lines and keep that valid). Quirks (03 §7.3, §8 Q5, Q6): parse `1 + f()(2)` as `1 + (f()(2))` and `a ? .5 : 1` as a ternary; record both in `deviations.md`.

- [ ] **Step 1: Write failing tests**, one `describe` per area, asserting `dump()` output: every row of the precedence table (for example `a & b + c` → `(Binary CONCAT (Identifier a) (Binary PLUS …))`, `!a == b` → `(Unary NOT (Binary EQ …))`, `2 ^ 3 ^ 2` left-associative, `-2 ^ 2` unary binds tighter); word operators in every casing (`a EQ b`, `a Eq b`, `a does not contain b`, `a greater than or equal to b`, `x mod2` → `MOD`, `a eq1` → not an operator); assignments (chained, every compound operator, `mod=`); literals (`.5`, `1e3`, `'it''s'`, `"a##b"` → text `a#b`, `"#a#b#c#"` with nested `"#f("x")#"`, `[a:1]`, `[:]`, `{x}`, trailing comma in literals); calls with named arguments (`f(a=1, b:2)`), `?.`, `::` with `java:`, `new a.b.C()`, `new "a.b.C"()`, `new java:java.util.HashMap()`, arrow functions (`x => x+1`, `(a, b) => { return a; }`, `() => 1`); stops: `parseExpression` with `{tagEnd: true}` on `a > b` stops before `>`; with `{hashEnd: true}` on `a + 1#` stops before `#`. Recovery: `a +` → `(Binary PLUS (Identifier a) (Missing expression))` with one `expected` error; `f(1, ` → one `unclosed` error; `"abc` → one error. Every test runs `checkInvariants`.
- [ ] **Step 2: Run** `pnpm run test:parser`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `parseExpression` as precedence climbing over the 03 §3 levels.
- [ ] **Step 4: Run** `pnpm run test:parser && pnpm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(parser): parse cfml expressions`.

### Task 5: Script statements

**Files:**
- Modify: `src/parser/statements.ts` (replace the stub)
- Create: `src/parser/test/statements.test.ts`; append to `docs/parser/deviations.md`

**Interfaces:**
- Consumes: Task 3's context and types; `parseExpression` (stub until Task 4 lands — write statement tests whose expressions are single identifiers or literals until then, and add richer cases once Task 4 is in); `parseTemplate` for tag islands.
- Produces: `parseScript`, `parseBlock`, `parseFunctionRest`, `parseComponentBody` as declared in Task 3.

Follow 02 entirely: the rule order (02 §1), statement endings and the newline rule (02 §2), which words are keywords where (02 §2.3), every construct of 02 §4, tags in script in both forms with the 02 §5 table (driven by `ctx.tags`: a name is a script tag when its `tagSyntax.script` is set, or the generic rule in 02 §5 applies), doc comments attached as 02 §6 says. Recovery synchronisation points: `;`, `}` (consumed only by the block that owns it), and a statement keyword at the start of a line. A stray `}` at script top level is an `unexpected` error, skipped. Quirks (02 §8): treat `else;` as `else` with an empty statement and use the looser `case` boundary in both places; record in `deviations.md`.

- [ ] **Step 1: Write failing tests**: every statement form in 02 §4 (if/else if/elseif/else, labelled loops, for-in with and without `var`, switch with `default` in the middle and non-constant cases, try with typed, dotted, string and one-word catches, finally); semicolon rules (`x = 1\ny = 2` is two statements, `return\nx` is `return x` per 02 §2, `/* */` hides a line break, `//` doesn't); functions with access, return type, `static`/`final`/`abstract` in any order, arguments with `required`, types, defaults and attributes, colon attributes (`access:remote`), `function f();` in an interface, doc comments attached with `@arg.hint`; `component extends="a.b" implements="c" { property name="x" type="string"; static { } }`, `abstract component`, sub-components, `property string name;` (implicit attributes), `import java:java.util.List;`, `param name="x" default="1";`, tags in script: `lock name="x" timeout=5 { }`, `cflock(name="x") { }`, `include "a.cfm";`, `abort;`, `http url="u" method="get" { httpparam name="a" value="b"; }`, `savecontent variable="s" { }`, tag island ```` ```<cfoutput>#x#</cfoutput>``` ````; mixed case (`FUNCTION F() { RETURN 1; }`, `IF (a) {} ELSE {}`). Recovery: `if (a { b = 1; } c = 2;` still finds `c = 2` as a statement with one error; an unclosed `{` at the end of the file gives one `unclosed` error; a function missing its name keeps its body.
- [ ] **Step 2: Run** `pnpm run test:parser`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the statement parser in the rule order of 02 §1.
- [ ] **Step 4: Run** `pnpm run test:parser && pnpm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(parser): parse cfscript statements and declarations`.

### Task 6: Templates and tags

**Files:**
- Modify: `src/parser/template.ts` (replace the stub)
- Create: `src/parser/test/template.test.ts`; append to `docs/parser/deviations.md`

**Interfaces:**
- Consumes: Task 3's context and types; `parseExpression` for `#…#`, expression attributes and attribute values (stub until Task 4 lands — use plain identifiers first); `parseScript` for `cfscript` bodies (stub until Task 5).
- Produces: `parseTemplate` as declared in Task 3; `parse(text, "template" | "component", …)` in `index.ts` now routes through it (a tag-syntax `.cfc` is a template whose root holds a `cfcomponent`; a script `.cfc` goes to `parseScript`).

Follow 01 entirely: the lexical model (01 §2), tag name resolution and custom tags (`cf_x`, `cfx_x`, `prefix:x` after `cfimport`), attribute reading (quoted, `#expr#`, unquoted; `unquotedAttributeAsString`), expression-attribute tags where `>` is never an operator (01 §4), body rules per `ctx.tags` with implicit close for free-body tags (their content becomes siblings), when `#…#` is live and `##` escapes (01 §4 hashes, via `ctx.flags.hashes`), nested `<!--- --->`, `cfscript` bodies, `cfprocessingdirective`. HTML `<!-- -->` is plain text. Unknown `cf` tags are generic tags with no error. Recovery: a mismatched end tag closes open tags down to its match and reports each unclosed one (`unclosed`); an end tag with no open tag is `strayEndTag` and becomes text; an unclosed tag (`<cfset x = 1` at end of file) gives one error; a `<` that isn't a tag is text.

- [ ] **Step 1: Write failing tests**: text and tags interleaved; `<cfset x = 1>`, `<cfif a GT b>…<cfelseif c>…<cfelse>…</cfif>` (the `cfelseif` and `cfelse` tags are children of the `cfif` body), `<cfif a > b>` closes at the first `>` (check 01 §4 for the exact rule), attributes of every kind, `attributeCollection`, self-closing `<cfhttp url="x" />`, `#x#` only live inside `<cfoutput>` and `<cfquery>`, `##` inside and outside, nested `<!--- a <!--- b ---> c --->`, `<cfscript>` body as statements, custom tags `<cf_widget>` and `<ui:button>` after `<cfimport prefix="ui" taglib="/tags">`, `<cfoutput>` with no end tag where the body rule requires one (error) versus a free-body tag with none (implicit end, siblings), `<CFOUTPUT>#X#</CfOutput>` (mixed case), tag-syntax `cfcomponent` with `cffunction`, `cfargument`, `cfproperty`. Recovery: `<cfif a><cfoutput></cfif>` reports the unclosed `cfoutput` and closes both; `</cfloop>` alone is a `strayEndTag` and text; `<cfset x = ` at the end of the file gives one error.
- [ ] **Step 2: Run** `pnpm run test:parser`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the template parser with a stack of open tags.
- [ ] **Step 4: Run** `pnpm run test:parser && pnpm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(parser): parse cfml templates and tags`.

### Task 7: Integration and recovery across the parser

**Files:**
- Create: `src/parser/test/integration.test.ts`, `src/parser/test/recovery.test.ts`, fixtures `resources/test/parser/files/*.cfm|cfc|cfs` (10–20 realistic files written by us: a tag component, a script component with static members and a sub-component, a template with queries and output, a `.cfs` script, an `Application.cfc`, a TestBox-style spec)
- Modify: `src/parser/*.ts` as the tests require

**Interfaces:**
- Consumes: Tasks 4–6.
- Produces: nothing new; a parser that passes every test below.

- [ ] **Step 1: Write failing tests** in `integration.test.ts`: closures with bodies inside expressions inside tag attributes (`<cfset f = function(a) { return a; }>`); `new component { function f() {} }`; `cfscript` inside `cfoutput` with `#x#` after it; a tag island inside a function inside a script component; every fixture file parses with no errors and passes `checkInvariants`; each syntax feature named in `scripts/grammar.test.mts` (`describe` groups "modern Lucee syntax", "sub-components", ".cfs script-only templates", "numeric struct keys in dot notation") parses with no errors; CRLF and BOM versions of two fixtures give the same tree shape (`dump`) as the LF versions.
- [ ] **Step 2: Write failing tests** in `recovery.test.ts`: every prefix of every fixture (cut at each line end and at 50 random offsets) parses without throwing and passes `checkInvariants`; after deleting one random character from a fixture, the declarations (components, functions) that the deletion didn't touch are still in the tree; each edit produces at most 3 errors; 10,000 nested `(` then `)`, `[`, `{` and `<cfif x>` each give exactly one `tooDeep` error and no exception; 50 random byte strings of 10 KB each parse and round-trip; a file that is one unclosed `"` of 100 KB gives one error.
- [ ] **Step 3: Run** `pnpm run test:parser`. Expected: some FAIL.
- [ ] **Step 4: Fix** the parser until they pass. Fix the behaviour documents first when a failure comes from a wrong rule.
- [ ] **Step 5: Run** `pnpm run test:parser && pnpm run check && pnpm test`. Expected: PASS.
- [ ] **Step 6: Commit** `test(parser): cover integration and error recovery` (and `fix(parser): …` commits for the fixes).

### Task 8: Conformance with Lucee

**Files:**
- Create: `src/parser/test/luceeShape.ts`, `src/parser/test/conformance.test.ts`, `resources/test/parser/conformance/*.cfm|cfc|cfs` with `*.lucee.json` goldens, `LUCEE_VERSION`, `known-differences.json`; complete `docs/parser/deviations.md`
- Modify: `CONTRIBUTING.md` (how to add a fixture and regenerate goldens)

**Interfaces:**
- Consumes: Task 1's `--goldens`; the parser.
- Produces: `toLuceeShape(result: ParseResult): unknown` (our tree in Lucee's vocabulary, 04 §4) and `normalise(ast: unknown, options: { positions: "none" | "offsets" }): unknown` (04 §8.4). `known-differences.json`: `[{ "file": "x.cfm", "path": "body[0].right", "reason": "…" }]`, where `path` is the location in the normalised tree.

Fixtures: the inputs of Lucee's own `astFromString` tests as summarised in 04 §7 (rewritten by us, not copied), one fixture per operator-table row group, and the cases in 04 §8.6; about 60 small files. Comparison follows 04 §8.2–8.4 with `positions: "none"`; then turn on `"offsets"` for the node types 04 §8.5 names. Each difference is either fixed in the parser, or listed in `known-differences.json` with a reason and in `deviations.md`.

- [ ] **Step 1: Write the fixtures** and run `pnpm run conformance:goldens`. Check `LUCEE_VERSION` says 7.1.2.195 and no fixture reports `"error"` unless intended (a fixture of invalid code has an `error` golden and checks that we report an error too).
- [ ] **Step 2: Write `conformance.test.ts`**: for each fixture, `deepStrictEqual(normalise(toLuceeShape(ours)), normalise(golden))`, skipping the paths in `known-differences.json`; a fixture with an `error` golden asserts that we report at least one error.
- [ ] **Step 3: Run** `pnpm run test:parser`. Expected: FAIL until the adapter and the differences are worked through.
- [ ] **Step 4: Implement** `toLuceeShape` and `normalise`; fix parser differences; list the intended ones. Then switch to `positions: "offsets"` for the node types in 04 §8.5 and repeat.
- [ ] **Step 5: Run** `pnpm run test:parser && pnpm run check && pnpm test`. Expected: PASS, and `known-differences.json` has a reason on every entry.
- [ ] **Step 6: Commit** `test(parser): check the tree against lucee's astfromstring`.

### Task 9: Incremental re-parsing

**Files:**
- Create: `src/parser/incremental.ts`, `src/parser/test/incremental.test.ts`
- Modify: `src/parser/index.ts` (`reparse` uses `incremental.ts`), `src/parser/context.ts` if regions need to start mid-text (the constructor already takes `start` and `end`)

**Interfaces:**
- Consumes: the complete parser.
- Produces: `reparse(previous, changes, options)` with the Task 3 signature, now incremental. `ParseResult` unchanged.

Algorithm (design, "Incremental re-parsing"): map the changes onto the old tree; find the smallest reusable region containing them — a `Block` (function, component, statement bodies), the `script` of a `cfscript` tag, or the `body` of a `Tag` — whose delimiters the edit didn't touch, and whose region would be parsed in the same context (record the `ContextFlags` a region was parsed with on the node or in a side table). Re-parse only that text with a `ParserContext` bounded to the region, splice the new children, tokens and errors in, and shift everything after by the length delta. If any check fails, parse the whole file. Reused regions should keep node identity outside the region (so the server can cache per node later).

- [ ] **Step 1: Write failing tests**: for every fixture, 200 random edits (insert a random character, delete a range of 0–10 characters, replace a word, type a whole line character by character), each applied with `reparse`, and after each, `deepStrictEqual` of `dump(root)`, `tokens` and `errors` against `parse()` of the new text; a test that typing inside a function body of a large fixture re-parses fewer than 10% of its characters (expose a counter `lastReparsedLength` on the result or via a test hook); an edit that deletes a `}` falls back to a full parse and still matches.
- [ ] **Step 2: Run** `pnpm run test:parser`. Expected: the region test FAILs (Task 3's `reparse` re-parses everything); the equivalence tests pass already.
- [ ] **Step 3: Implement** `incremental.ts`.
- [ ] **Step 4: Run** `pnpm run test:parser && pnpm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(parser): re-parse only the region an edit touches`.

### Task 10: Benchmark and corpus

**Files:**
- Create: `scripts/parser-bench.mts`, `scripts/parser-corpus.mts`, `scripts/parser-corpus.json` (the list of repositories)
- Modify: `package.json` (`bench:parser`, `corpus:parser`), `.gitignore` (`vendor/corpus/`), `CONTRIBUTING.md`, parser code for any performance fix

**Interfaces:**
- Consumes: the compiled parser in `out/parser/index.js` (the scripts run `tsc` first).
- Produces: `pnpm run bench:parser` prints, for generated files of 2,000 and 20,000 lines, a minified 1 MB single line, and a keystroke-by-keystroke edit session, the median and 95th percentile times against the targets in Global Constraints, and exits non-zero when a median misses a target. `pnpm run corpus:parser [--fetch]` clones the listed repositories (shallow, into `vendor/corpus/`), parses every `.cfm`, `.cfml`, `.cfc`, `.cfs`, and reports: exceptions (must be 0), invariant failures (must be 0), files with errors, the 20 most common error messages, and the slowest files.

Repository list: about 20 public CFML projects, for example Lucee's own tests (`lucee/Lucee`, `test/` folder only), the Lucee docs, ColdBox, TestBox, CommandBox, DocBox, FW/1, CFWheels and cfdocs. The names above are from memory: confirm each repository's owner/name and licence with `gh repo view` before adding it, and pin each to a commit SHA in `parser-corpus.json` so runs are repeatable. Nothing fetched is committed.

- [ ] **Step 1: Write the benchmark** and run `pnpm run bench:parser`. Expected: a table; note any target missed.
- [ ] **Step 2: Write the corpus script** and run `pnpm run corpus:parser --fetch`. Expected: 0 exceptions and 0 invariant failures.
- [ ] **Step 3: Fix** performance misses and corpus findings in the parser (profile with `node --cpu-prof`). For each corpus error on code that Lucee runs, add a minimal fixture to Task 7's tests or Task 8's conformance set first, then fix.
- [ ] **Step 4: Run** `pnpm run bench:parser` (exit 0), `pnpm run corpus:parser` (0 exceptions), `pnpm run check && pnpm test`.
- [ ] **Step 5: Commit** `feat(parser): add benchmark and corpus scripts` and the fixes as `fix(parser)` / `perf(parser)`.

### Task 11: Documentation and wrap-up

**Files:**
- Modify: `CONTRIBUTING.md` (new section "The parser": layout of `src/parser/`, the node types, how to add syntax, the test groups, the clean-room rule, links to the behaviour documents, goldens, benchmark and corpus), `CLAUDE.md` (the clean-room rule in Essentials; that goldens come from `pnpm run conformance:goldens` and need Java; that parser tests run with `pnpm run test:parser` on the compiled output), `docs/ROADMAP.md` (tick "CFML parser", "Lucee tag definitions" and "Conformance with Lucee"; change the conformance item to say goldens are generated offline with a Lucee jar and checked in CI without Java)

**Interfaces:**
- Consumes: everything above.
- Produces: the pull request.

- [ ] **Step 1: Write the documentation** changes.
- [ ] **Step 2: Run** `pnpm run check && pnpm test && pnpm run bench:parser`. Expected: all pass.
- [ ] **Step 3: Commit** `docs(parser): document the parser, its tests and tools`.
- [ ] **Step 4: Push and open the pull request** `feat(parser): add an editor-first cfml parser` with a summary of the tasks, the benchmark table, the corpus numbers and the list of deviations.
