# 04 - Lucee `astFromString()` / `astFromPath()` output format

Clean-room behavioural description of the JSON-like struct that Lucee 7 returns from its AST
functions, written so that a TypeScript CFML parser can be conformance-tested against it.

- Source examined: Lucee checkout at commit `9276b44` (partial tree: `core/src/main/java/lucee/transformer/**`,
  the two BIFs, `loader/.../AstUtil.java`, and the test suite). All `File.java:line` citations are relative to
  `core/src/main/java/lucee/` unless they start with `loader/` or `test/`.
- The compiler entry point that the BIFs call (`config.getCompiler().ast(...)`, implemented in a
  `CFMLCompilerImpl`-like class) is **not in this checkout**. Everything it does (root metadata keys, unwrapping
  of script components) is described from the tests, and marked as such.
- Casing: TestBox's `toBe` / `assertEquals` compare strings case-insensitively, so the tests don't prove case. The
  case rules in this document were confirmed by probing Lucee 7.1.2.195 (§9 item 3). Where a line below says
  otherwise, §9 wins.

---

## 1. Overview

- The tree is a nest of CFML structs (ordered/"linked" structs, so key order is stable) and arrays. Each node is
  built by a `dump(Struct)` method on the compiler's internal node classes (`transformer/Node.java:33`).
  The output is produced **after** Lucee's normal parse + tag evaluators run, in a special "AST mode" that
  switches off some rewrites (see section 4.9), so the tree is a compiler IR dressed in ESTree vocabulary,
  not a pure syntax tree.
- Vocabulary is ESTree-inspired (`Program`, `BlockStatement`, `ExpressionStatement`, `Identifier`,
  `MemberExpression` with `computed`/`optional`, `CallExpression`, `AssignmentExpression`, `BinaryExpression`,
  `UnaryExpression`, `UpdateExpression`, `ConditionalExpression`, `IfStatement`, `ForStatement`,
  `ForOfStatement`, `WhileStatement`, `DoWhileStatement`, `SwitchStatement`/`SwitchCase`, `TryStatement`/
  `CatchClause`, `ReturnStatement`, `ObjectExpression`/`Property`, `ArrayExpression`, `NewExpression`,
  `TemplateLiteral`, `FunctionDeclaration`), plus Lucee-specific types (`CFMLTag`, `Attribute`, `TagIsland`,
  `NamedArgument`, `CastExpression`, `StringLiteral`, `NumberLiteral`, `IntegerLiteral`, `LongLiteral`,
  `BooleanLiteral`, `NullLiteral`, `EmptyLiteral`, `StringArrayLiteral`, `ClosureDeclaration`,
  `LambdaDeclaration`, `AbortStatement`, `RetryStatement`, `SystemOutStatement`).
- Big differences from ESTree:
  - Operators are **upper-case words** (`PLUS`, `CONCAT`, `EQ`, `AND`, `PLUS_ASSIGN` ...), not symbols (except
    `++`/`--` in `UpdateExpression`).
  - Most CFML tags, in tag files **and** in script (`abort;`, `break;`, `param ...;`, `lock {}`, `cfhttp(...)`,
    `throw(...)`), become a generic `CFMLTag` node with an `attributes` array. Only a few script constructs get
    dedicated statement nodes.
  - Positions are inline `start`/`end` structs (`line`, `column`, `offset`), not `loc`/`range`; many nested nodes
    have no position at all.
  - Comments never appear as nodes. Doc comments only show up as `docblock`/`annotations` on functions and
    components.
  - Expression statements in script are **not** wrapped: `x = 1;` is directly an `AssignmentExpression` in the
    body array. `ExpressionStatement` is used only for *output* (template text and `#expr#` output).

## 2. API

### 2.1 `astFromString( cfmlCode [, mode] )`

- BIF class `runtime/functions/ast/AstFromString.java`. Introduced 7.0.0.296 (`resource/fld/core-base.fld:1607-1610`).
- 1 or 2 arguments, otherwise a function-argument-count error (`AstFromString.java:18`).
- `cfmlCode` is converted to string; a null value is treated as the empty string (`AstFromString.java:20-21`).
- `mode` (since 7.0.1.51, `core-base.fld:1628-1631`):
  - `"tag"` (default, also used when the value is absent or null) - source is a tag-based template.
  - `"script"` - source is pure CFScript.
  - Comparison is case-insensitive. Any other value throws a function exception whose text names the
    parameter `mode` and lists the valid values tag/script (`AstFromString.java:24-31`; test
    `test/functions/astFromString.cfc:210-221`).
- The source is wrapped as an in-memory source with **no source offset** (`AstFromString.java:34`), so positions
  are relative to the given string.
- In tag mode a `.cfc`-style script component string is *not* auto-detected: `component { ... }` passed in tag
  mode is parsed as template text (a `StringLiteral` output). Lucee's own test for "should parse as component"
  is in a skipped suite (`test/tickets/LDEV5839.cfc:1`, `skip=true`). Use `mode="script"` for script code.

### 2.2 `astFromPath( path )`

- BIF class `runtime/functions/ast/AstFromPath.java`. Exactly 1 argument (`AstFromPath.java:18`).
- The argument is resolved to a file resource (it must exist), then to a page source via the mappings; if it cannot
  be mapped a function exception "cannot map [...] to a mapping" is thrown (`AstFromPath.java:20-22`). Paths
  outside any mapping, and `../` paths, are expected to work (`test/tickets/LDEV5437.cfc`).
- Mode is chosen from the file, not by the caller (`transformer/cfml/tag/CFMLTransformer.java:151-215`):
  - script extension (`.cfs`): the text is internally wrapped in `<cfscript>` ... `\n</cfscript>` with a source
    offset equal to the length of the opening tag, so reported positions still refer to the original file
    (`CFMLTransformer.java:175-183`, `transformer/Position.java:35-49`).
  - component extension (`.cfc`): if the file contains no `<cf`/`</cf` at all, or starts with a script
    component, it is wrapped in `<cfscript>` the same way and flagged "wrapped in script"
    (`CFMLTransformer.java:184-202`). If tag parsing fails for a `.cfc` it is retried as script
    (`CFMLTransformer.java:219-225`).
  - anything else: tag mode.
- Observable result per the tests: for a script `.cfc`, the root `body` contains the `component` `CFMLTag`
  directly - the synthetic `cfscript` wrapper is not visible (`LDEV6006.cfc` "astFromPath should not wrap script
  component in cfscript"; `LDEV6007.cfc` "should return component at root"). The same holds for a `.cfc` file
  that literally contains `<cfscript>component {...}</cfscript>` (`LDEV6007.cfc` "should parse cfscript-wrapped
  component": `body` length 1, `body[1].name == "component"`). The unwrapping happens in the compiler class that
  is not in the checkout.
- `sourceType` is `"script"` for a script component even if it contains tag islands (`LDEV6009.cfc`).

### 2.3 Java helper

`loader/src/main/java/lucee/runtime/util/AstUtil.java:22-43` exposes `astFromString(String)` and
`astFromPath(Object)` to Java/extension code by invoking the same BIFs (no `mode` overload). It is also callable
from CFML as `new lucee.runtime.util.AstUtil().astFromString(...)` (`test/functions/astFromString.cfc:13-18`).

### 2.4 Engine settings that change the output

These come from the running engine/application and are echoed on the root (section 3.1). A conformance harness
must pin them:

- `dotNotationUpperCase` (mapping/app "preserve case" setting, overridable by `<cfprocessingdirective
  preservecase>`; `transformer/cfml/evaluator/impl/ProcessingDirective.java:48-57`): when true (the default),
  dot-notation keys and plain identifiers are reported upper-cased (`A`, `VARIABLES`, `WHATEVER`).
- `handleUnquotedAttrValueAsString` (config; `CFMLTransformer.java:442`): affects whether an unquoted tag
  attribute value is a string literal or an expression.
- `ignoreScopes` (page context setting passed to the compiler, `runtime/PageContextImpl.java:4146-4162`): affects
  scope resolution (whether `url.x` etc. are recognised as scopes).

## 3. Root and common fields

### 3.1 Root node

Example, `astFromString("Susi")` serialised compactly (`test/functions/astFromString.cfc:21-26`):

```json
{"start":{"line":1,"column":0,"offset":0},"end":{"line":1,"column":4,"offset":4},
 "type":"Program",
 "body":[{"start":{...},"end":{...},"type":"ExpressionStatement",
          "expression":{"start":{...},"end":{...},"type":"StringLiteral","value":"Susi","raw":"Susi"}}],
 "sourceType":"tag","dotNotationUpperCase":true,"handleUnquotedAttrValueAsString":true}
```

| key | meaning |
|---|---|
| `type` | always `"Program"` (`transformer/bytecode/PageImpl.java:2507`) |
| `body` | array of top-level statements |
| `start`, `end` | copied from the **first body element that has a `start`** and the **last body element that has an `end`** (`PageImpl.java:2501-2533`). They are set to null first so they come first in key order. With an empty body they stay null (see open questions). |
| `sourceType` | `"tag"` or `"script"` (set by the compiler; `LDEV6009.cfc`) |
| `dotNotationUpperCase` | boolean (`LDEV6009.cfc`) |
| `handleUnquotedAttrValueAsString` | boolean (`LDEV6009.cfc`) |

Root body content:
- tag mode: template text (`ExpressionStatement`), `CFMLTag` nodes, `#expr#` output. A `<cfscript>` block is a
  `CFMLTag` named `script` whose `body.body` holds the script statements (`astFromString.cfc:42-46`).
- script mode (`astFromString(..., "script")`): the script statements directly, with no `cfscript` wrapper
  (`LDEV6041.cfc`, `LDEV6006.cfc`: `ast.body[1]` is the `AssignmentExpression` / the `component` tag).

### 3.2 Fields common to all nodes

- `type` - node type string. **Not unique as a discriminator**: function parameter entries and catch `param`
  structs use a key called `type` for a *type annotation* instead (section 4.6, 4.5).
- `start`, `end` - optional position structs (section 5). Present on most statement nodes and on expression
  nodes the parser gave a position; absent on many synthetic or nested nodes (inner links of member chains,
  `NamedArgument`, `Property`, `Attribute`, `SwitchCase`, `CatchClause`, plain tag bodies).
- No `parent` links, no `loc`, no `range`, no `comments`.
- Keys whose value is null (`alternate`, `test` of default case, `argument` of bare return) may be absent when
  read from CFML (Lucee's `structKeyExists` is false for null values) and may serialise as `null` or be dropped by
  `serializeJSON` depending on null-support settings. Treat null and absent as equal.

## 4. Node type reference

### 4.1 Summary table

| `type` | produced by (cite) | keys besides `type`/`start`/`end` |
|---|---|---|
| `Program` | `bytecode/PageImpl.java:2501` | `body[]`, `sourceType`, `dotNotationUpperCase`, `handleUnquotedAttrValueAsString` |
| `BlockStatement` | `bytecode/BodyBase.java:324` | `body[]`; `static: true` for static blocks (`bytecode/StaticBody.java:37-41`) |
| `ExpressionStatement` | `bytecode/statement/PrintOut.java:117` | `expression` |
| `CFMLTag` | `bytecode/statement/tag/TagBase.java:231` | `name`, `nameSpace`, `nameSpaceSeparator`, `fullname`?, `appendix`?, `isBuiltIn`?, `docblock`?, `annotations`?, `attributes[]`, `body`? |
| `Attribute` (inside `attributes`) | `TagBase.java:291-300` | `name`, `separator`, `value` (no position) |
| `TagIsland` | `bytecode/statement/TagIsland.java:41` | `body[]` (an array, not a BlockStatement) |
| `IfStatement` | `bytecode/statement/Condition.java:164` | `test`, `consequent`, `alternate` |
| `ForStatement` | `bytecode/statement/For.java:131` | `label`?, `init`?, `test`?, `update`?, `body` |
| `ForOfStatement` | `bytecode/statement/ForEach.java:175` | `declaration`?, `label`?, `left`, `right`, `body` |
| `WhileStatement` | `bytecode/statement/While.java:112` | `label`?, `test`, `body` |
| `DoWhileStatement` | `bytecode/statement/DoWhile.java:104` | `label`?, `body`, `test` |
| `SwitchStatement` | `bytecode/statement/Switch.java:188` | `discriminant`, `cases[]` |
| `SwitchCase` | `Switch.java:204,223` | `test` (null for default), `consequent` (no position) |
| `TryStatement` | `bytecode/statement/TryCatchFinally.java:393`, `TryCatch.java:84` | `body`, `handlers[]`?, `finalizer`? |
| `CatchClause` | `TryCatchFinally.java:408` | `param`, `body`? |
| `ReturnStatement` | `bytecode/statement/Return.java:110` | `argument` (node or null) |
| `AbortStatement` | `bytecode/statement/Abort.java:54` | - (never seen from source, see §9 item 5) |
| `RetryStatement` | `bytecode/statement/Retry.java:58` | - (never seen from source, see §9 item 5) |
| `SystemOutStatement` | `bytecode/statement/SystemOut.java:67` | `argument` (never seen from source, see §9 item 5) |
| `FunctionDeclaration` | `bytecode/statement/udf/FunctionImpl.java:112`, `Function.java:736` | see 4.6 |
| `ClosureDeclaration` | `udf/Closure.java:55` | as FunctionDeclaration minus `name` |
| `LambdaDeclaration` | `udf/Lambda.java:55` | as FunctionDeclaration minus `name` |
| `AssignmentExpression` | `expression/var/Assign.java:343`, `DynAssign.java:102`, `op/AbsOpUnary.java:272`, `op/OpVariable.java:64` | `operator`, `declaration`?, `left`, `right`, `final`? |
| `UpdateExpression` | `op/AbsOpUnary.java:260` | `operator` (`++`/`--`), `prefix`, `argument` |
| `BinaryExpression` | `op/OpNumber.java:171`, `OpBigDecimal.java:124`, `OpBool.java:170`, `OpDecision.java:168`, `OpString.java:146`, `OpElvis.java:205`, `expression/FailSafeExpression.java:83` | `operator`, `left`, `right` |
| `UnaryExpression` | `op/OpNegate.java:98`, `OpNegateNumber.java:108` | `operator`, `prefix` (always true), `argument` |
| `ConditionalExpression` | `op/OpContional.java:89` | `test`, `consequent`, `alternate` |
| `TemplateLiteral` | `op/OpString.java:119` | `quoteChar`?, `quasis[]`, `expressions[]` |
| `CastExpression` | `cast/CastBoolean.java:133`, `CastInt.java:139`, `CastNumber.java:146`, `CastString.java:99`, `CastOther.java:555` | `typeAnnotation`, `argument` |
| `Identifier` | `expression/var/VariableImpl.java:1135,1312`, `ExpressionInvoker.java:165` | `name` |
| `MemberExpression` | `VariableImpl.java:1316-1348`, `ExpressionInvoker.java:183` | `origin`?, `computed`, `optional`?, `static`?, `object`, `property` |
| `CallExpression` | `VariableImpl.java:1252`, `expression/var/Call.java:75`, `ExpressionInvoker.java:156` | `isBuiltIn`?, `callee`, `arguments[]` |
| `NewExpression` | `VariableImpl.java:1215` | `callee`, `arguments[]` |
| `ObjectExpression` | `VariableImpl.java:1164`, `expression/var/EmptyStruct.java:45` | `ordered`?, `properties[]` |
| `Property` | `VariableImpl.java:1175` | `key`, `value`, `separator` (no position) |
| `ArrayExpression` | `VariableImpl.java:1201`, `EmptyArray.java:45` | `elements[]` |
| `NamedArgument` | `expression/var/NamedArgumentImpl.java:123` | `name`, `value`, `separator` (no position on the wrapper; `name` and `value` have positions; probed: `f(a:1, b=2)` gives separators `":"` and `"="`, `name` is `Identifier A`/`B`) |
| `StringLiteral` | `literal/LitStringImpl.java:235`, `expression/type/CollectionKey.java:53` | `value`, `raw`, `quoteChar`? |
| `NumberLiteral` | `literal/LitNumberImpl.java:162` | `raw`, `value` |
| `IntegerLiteral` | `literal/LitIntegerImpl.java:129` | `value` (never seen from source, see §9 item 5) |
| `LongLiteral` | `literal/LitLongImpl.java:119` | `value` |
| `BooleanLiteral` | `literal/LitBooleanImpl.java:135` | `value` |
| `NullLiteral` | `literal/Null.java:88`, `literal/NullConstant.java:81` | - |
| `EmptyLiteral` | `literal/Empty.java:31` | - |
| `StringArrayLiteral` | `expression/type/CollectionKeyArray.java:64`, `LiteralStringArray.java:63` | `value` (array of strings) |

Nodes that emit nothing of their own and delegate to a wrapped node (they are invisible in the output):
`ExpressionAsStatement` (`statement/ExpressionAsStatement.java:91`), `ArgumentImpl` (positional call argument,
`expression/var/ArgumentImpl.java:93`), `VariableRef` (`VariableRef.java:80`), `VariableString`
(`VariableString.java:105`), `FunctionAsExpression`/`ClosureAsExpression` (`expression/FunctionAsExpression.java:58`),
`ComponentAsExpression` (dumps the inline `component` `CFMLTag`, `expression/ComponentAsExpression.java:87`),
`ExpressionInvoker` with no members (`ExpressionInvoker.java:136-139`). The interpreter-side expression base
class has an empty dump (`transformer/interpreter/expression/ExpressionBase.java:78`) - not used by these BIFs.

`Break`/`continue` have no statement node class with a dump: they come out as `CFMLTag` (`break`, `continue`).

### 4.2 Statements and output

**ExpressionStatement** - only for *output*:
- Template text between tags (tag mode, and inside tag bodies such as `cfoutput`): `expression` is a
  `StringLiteral` whose `value` is the text and whose `raw` is the exact source slice, with **no** `quoteChar`
  (`LDEV5981.cfc`). Inside `cfoutput` (where `#` is live) a doubled `##` stays doubled in `raw` and is single in
  `value`; outside `cfoutput`, `#name#` is plain text and appears verbatim in both (`LDEV5981.cfc`,
  `CFMLTransformer.java:611-725`).
- `#expr#` output inside an expression-parsing body (`cfoutput`, `cfquery`, ...): `expression` is the parsed
  expression (`CFMLTransformer.java:632-634`). In `cfquery` the expression arrives wrapped in a `CastExpression`
  (`LDEV6008.cfc`: `expression.type == "CastExpression"`, `argument` is the `CallExpression`).
- Text is split at every `<` and at each `#...#`. Adjacent text pieces are merged into one literal while the
  accumulated text is under 1024 characters (`BodyBase.java:131-157`). The merged literal keeps the **first**
  piece's `start`/`end`, so the literal's `end` can be stale; the enclosing `ExpressionStatement` also keeps the
  first piece's positions (`BodyBase.java:148-151`).
- Comments `<!--- ... --->` are removed and leave no node (`LDEV6038.cfc`: `<cfset a = 1><!--- c ---><cfset b = 2>`
  gives exactly 2 body entries). HTML comments `<!-- -->` are ordinary text (`LDEV5983.cfc` counts them once).
- Whitespace between tags is text too, so real templates contain many whitespace-only `ExpressionStatement`s
  (Lucee's own tests filter them, e.g. `LDEV6016.cfc:91`).

**Script expression statements** (`x = 1;`, `foo();`, `i++;`) are placed in the body directly as their
expression node (no wrapper; `ExpressionAsStatement.java:91`; `LDEV6018.cfc` `ast.body[1].type ==
"AssignmentExpression"`).

**IfStatement** (script `if`; `Condition.java:164-205`): `test`, `consequent` (a `BlockStatement`), `alternate`.
An `else if` chain is nested: the `alternate` of each level is a new `IfStatement` struct that carries only
`type`/`test`/`consequent`/`alternate` (no positions). A final `else` puts its `BlockStatement` in `alternate`;
no else gives `alternate: null`. Tag `<cfif>` is *not* an `IfStatement`: it is a `CFMLTag` `if` whose body holds the
`cfelseif`/`cfelse` tags as flat children (`bytecode/statement/tag/TagIf.java:51`).

**Loops** (`For.java`, `ForEach.java`, `While.java`, `DoWhile.java`): `label` is a plain string, present only for
labelled loops (`LDEV6030.cfc`: `outer: for(...)`). `ForStatement.init/test/update` are omitted when empty
(`For.java:141-157`, `LDEV5898.cfc`). `for (x in y)` is `ForOfStatement` with `left` = the loop variable
(dumped as a variable), `right` = the collection, and `declaration: "var"` when written `for (var x in y)`
(`ForEach.java:180-182`, `LDEV6041.cfc`). `for (var i = 1; ...)` puts `declaration: "var"` on the `init`
`AssignmentExpression` (`LDEV6041.cfc`). `cfloop` in tags (and `loop ... {}` / `cfloop(...) {}` in script) is a
`CFMLTag` `loop` (`astFromString.cfc:172-186`).

**SwitchStatement** (script `switch`; `Switch.java:188-235`): `discriminant`, `cases[]` of `SwitchCase`
(`test`, `consequent` BlockStatement). The default case is appended **last** regardless of where it appeared in
source, with `test: null` (`Switch.java:221-234`). (`NativeSwitch.java:215` dumps integer `IntegerLiteral` tests; it
is a bytecode-time optimisation and should not appear in AST-mode output.)

**TryStatement** (script `try`; `TryCatchFinally.java:393-446`): `body`, `handlers[]` (omitted when there are no
catches), `finalizer` (omitted when there is no finally). Each `CatchClause` has `param` and `body`. `param` is a
plain struct with **no** `type` discriminator: `param.type` is the catch type as a *plain string* when it was a
literal, otherwise the dumped expression struct; `param.name` is the dumped catch variable. The variant in
`TryCatch.java:84-117` (an internal listener construct) emits one `CatchClause` with an empty `param`.

**ReturnStatement** (script `return`; `Return.java:110`): `argument` is the expression or null. Tag `<cfreturn>`
is a `CFMLTag` `return` with one attribute `expr`; a bare `<cfreturn>` has `expr` = `NullLiteral`
(`LDEV6030.cfc`).

**break / continue**: `CFMLTag` named `break`/`continue`. A label appears as an attribute named `label`
(`<cfbreak outer>`, `continue outer;`) whose value is a `StringLiteral` without `quoteChar` for unquoted labels;
with no label, `attributes` is empty (`LDEV6030.cfc`, `LDEV6015.cfc`, `CFMLTransformer.java:1218-1226`). Lucee
notes break and continue label value types may differ (skipped test `LDEV6015.cfc:181`).

**Static blocks** (`static { ... }` in a component): `BlockStatement` with `static: true`, positioned (it has
`start`), `body` = statements. Each static block stays a separate node at its source position; a tag
`cffunction modifier="static"` is wrapped in its own static `BlockStatement` too (`LDEV6016.cfc`,
`transformer/cfml/evaluator/impl/Static.java:93-101`). `final` assignments inside carry `final: true`.

**TagIsland** (triple-backtick block inside script): `{type:"TagIsland", start, end, body:[...]}` where `body` is a
plain array of the tag-mode statements; the backticks produce no text nodes (`LDEV5986.cfc`,
`cfml/script/AbstrCFMLScriptTransformer.java:2215-2237`). `start` is just after the opening backticks, `end` just
after the closing ones.

**AbortStatement / RetryStatement / SystemOutStatement**: exist in the dumper but ordinary `abort;` in script
comes out as a `CFMLTag` (`LDEV6035.cfc`). `Abort` nodes are created by tag helpers (`TagHelper`), `SystemOut`
by the dynamic invoker - expect them rarely, if ever, from parsed source.

### 4.3 Tags (`CFMLTag`)

Keys, in emission order (`TagBase.java:231-307`):

| key | value |
|---|---|
| `type` | `"CFMLTag"` |
| `isBuiltIn` | `true` only for tags from the core `cf` tag library; omitted otherwise (custom `cf_x` tags, imported prefix tags, unknown tags) (`TagBase.java:237-242`, `LDEV5836.cfc`) |
| `name` | tag name without prefix, from the tag library (lower case for core tags: `loop`, `script`, `set`). For tags whose library entry has an empty name (imported custom tags) the appendix is used (`LDEV6031.cfc`: `<my:hello>` has `name == "hello"`) |
| `nameSpace` | `"cf"` for core tags; the import prefix (e.g. `"my"`) for `cfimport` custom tags |
| `nameSpaceSeparator` | `""` for `cf`; `":"` for prefixed imports |
| `appendix` | only when present: the part after the library tag name (e.g. `cf_hello` -> appendix `hello`) |
| `fullname` | tag as named in source context. Tag mode: library full name (`cfloop`) + appendix. Script: `cf`-prefixed forms give `cfabort`, `cfloop`; shorthand forms give the bare word as written (`abort`, `loop`, `http`) (`LDEV6035.cfc`, `AbstrCFMLScriptTransformer.java:1598-1602,1722-1727,2288`, `CFMLTransformer.java:808-814`). Unknown tags keep source spelling (`cfUnknown`, `astFromString.cfc:124-130`) |
| `docblock` | component/interface only: raw `/** ... */` text (`LDEV5990.cfc`) |
| `annotations` | component/interface only: struct with `description` (docblock prose) and one key per `@tag`; literal values as plain strings, otherwise node structs |
| `attributes` | array of `Attribute`, **source order**, only attributes written in source (evaluator-added defaults and internal ids are excluded; `TagBase.java:285-300`, `LDEV6036.cfc`, `LDEV5982.cfc`, `LDEV6031.cfc`, `LDEV6027.cfc`) |
| `body` | a `BlockStatement` when the tag has a body (even an empty one: `<cfloop ...></cfloop>` gives `{"type":"BlockStatement","body":[]}` with no positions). Omitted for body-less tags such as `cfset` |

`Attribute`: `{name, type:"Attribute", separator, value}` - `name` is the attribute name (as given by the tag
library / source, e.g. `from`, `index`), `separator` is `"="` (default) or `":"` (script `access:remote`
style; `statement/tag/Attribute.java:39,93-103`, `LDEV6011.cfc`), `value` is an expression node.

Attribute value rules (AST mode always parses attribute values as full expressions, `CFMLTransformer.java:1380-1384`):
- Quoted string `"i"`/`'i'` -> `StringLiteral` with `quoteChar`; `raw` is always the double-quoted,
  re-escaped form (`"\"i\""`) regardless of the original quote (`LitStringImpl.java:239-250`).
- Unquoted word `index=i` -> `StringLiteral` without `quoteChar`, `raw` `"\"i\""` (`LDEV5981.cfc`).
- Attributes typed numeric/boolean in the tag library are cast; a literal cast is folded, so `from="1"` is
  `NumberLiteral {raw:"1", value:1}` and its position spans the quotes (`astFromString.cfc:29-32`). Unquoted
  `true/false` become `BooleanLiteral` (`LDEV6032.cfc`). An unquoted number on a string-typed attribute stays
  a `StringLiteral` without `quoteChar` (`LDEV6015.cfc`, `cfimage width=100`).
- A non-literal value on a typed attribute becomes a `CastExpression` (e.g. `param e type=struct;` gives
  `CastExpression{argument: Identifier STRUCT}`, `LDEV6015.cfc`).
- `#expr#` inside an attribute (e.g. `condition="#x.foo()#"`) is parsed to the expression, not left as a
  string (`LDEV5989.cfc`).
- Valueless attribute (`<cfdump abort>`) -> the library's "undefined value", usually `BooleanLiteral true`
  (`CFMLTransformer.java:1281-1289`, `LDEV6032.cfc`).
- "No-name" tags: `<cfset x = 1>` has one attribute (library name `noName` for `set`, but `Attribute.name` is the lower case `noname`;
  `resource/tld/core-base.tld:5278-5283`) whose `value` is the `AssignmentExpression` (`LDEV6015.cfc:35-42`).
  `<cfreturn x>` -> attribute `expr`. Shorthand script forms like `param struct e;` produce synthetic
  attributes whose values have **no position** (`LDEV6015.cfc` "StringLiteral WITHOUT position for shorthand
  type").

Tag-based functions and components stay tags: `<cffunction>`/`<cfargument>` are `CFMLTag` `function`/`argument`
with all source attributes, including custom ones (`LDEV5969.cfc`); tag components are `CFMLTag` `component`;
`cfproperty`/script `property` are `CFMLTag` `property`. Script `component {}` is also a `CFMLTag`
`component` whose `body.body` contains `FunctionDeclaration`s (`LDEV6007.cfc`). Inline components inside
expressions dump the same `component` tag (`ComponentAsExpression.java:87`).

Unknown tags: in AST mode an unknown `cf` tag does not raise an error; a placeholder tag definition is created
(`CFMLTransformer.java:776-781`), so `<cfUnknown susi="1">` / `<cfUnknown .../>` / with body all produce a
`CFMLTag` (`astFromString.cfc:117-157`). Unknown *script* tags are not supported yet (skipped tests
`astFromString.cfc:223-246`).

### 4.4 Expressions

**Identifier and member chains** (`VariableImpl.java:1122-1357`). A variable reference is a scope (optional)
plus a list of members. The dumper:
1. turns a known scope into a leading member named by a fixed upper-case table: `APPLICATION`, `ARGUMENTS`,
   `CALLER`, `CGI`, `CLIENT`, `CLUSTER`, `COOKIE`, `FORM`, `LOCAL`, `REQUEST`, `SERVER`, `SESSION`, `THREAD`,
   `URL`, `VARIABLES`; the `var` pseudo-scope also becomes `LOCAL`. Undefined scope adds nothing
   (`VariableImpl.java:1097-1120`). Source spelling of the scope is lost (`LDEV6041.cfc` skipped tests).
2. a single plain member -> `{type:"Identifier", name}`.
3. otherwise folds left to right: each data member wraps the previous node as
   `{type:"MemberExpression", origin?, computed, optional?, static?, object, property}`; each function member
   makes a `CallExpression`.
- `computed` is true for bracket notation with a literal key, and for any non-literal key. Dot property ->
  `property: Identifier`. Bracket string literal -> `property` is the dumped `StringLiteral` (with `quoteChar`).
  Bracket number literal -> a `StringLiteral` of the digits **without** `quoteChar` (probed: `h.i[1]` gives
  `StringLiteral "1"`; keys are strings), not a `NumberLiteral`. Bracket variable -> `property` is a `CastExpression{typeAnnotation:"string", argument: ...}`
  (`LDEV6013.cfc`, `LDEV6015.cfc`, `LDEV6024.cfc`).
- `optional: true` only on the link written with `?.` (`LDEV6018.cfc`: `a.b?.c.d` marks only `.c`).
- `origin: "var"` on every `MemberExpression` link of a `var`-declared variable (`VariableImpl.java:1317`).
- `static: true` for `Class::member` and `super::member`; the `object` is then `Identifier` with the class name as
  written (`MyClass`, or `java:` + name) or `super` (`VariableImpl.java:1367-1447`, `LDEV6011.cfc`).
- Only the outermost node of a chain has `start`/`end` (from the variable); inner links have none
  (`astFromString.cfc:42-46`).
- Names: with `dotNotationUpperCase`, dot keys and bare identifiers are upper-case (`A`, `B`, `C`, `WHATEVER`,
  `FOO`); bracket string keys keep their case. A dynamic (non-literal) member name is emitted as a node
  struct instead of a string (`VariableImpl.java:1359-1365`).

**CallExpression**
- Function call on a variable: `{type:"CallExpression", isBuiltIn?, callee, arguments[]}` where `callee` is
  `Identifier` (first member) or `MemberExpression` (method call, with `optional`/`static` as above)
  (`VariableImpl.java:1250-1305`). Only the outermost call/member of the chain has positions.
- `isBuiltIn: true` when the function resolves to a built-in function (BIF); omitted for UDFs and methods
  (`LDEV5836.cfc`: `len`, `ucase`, `now` true; `myFunction` false). Probed: **all** callee names are upper case,
  built-in or not (`WriteOutput(1)` gives `callee.name` `WRITEOUTPUT` with `isBuiltIn:true`; `f()` gives `F` with no
  `isBuiltIn`). The callee `Identifier` has no position. The tests' lower-case names only look lower case because
  they compare case-insensitively.
- `arguments` are the **source** arguments only: hidden arguments that evaluators append for `queryExecute`,
  `isDefined`, `dump`, `throw`, etc. are not shown (`LDEV5978.cfc`, `LDEV5979.cfc`, `LDEV5980.cfc`). Positional
  arguments are the bare expression nodes; named ones are `NamedArgument {name, value, separator}` where `name`
  is a node (e.g. `Identifier ARG1`), `separator` `"="` or `":"` (`NamedArgumentImpl.java:123-138`,
  `LDEV6011.cfc`).
- Call on a non-variable expression (`Call.java:75`) and member access on arbitrary expressions
  (`ExpressionInvoker.java:134-214`, e.g. `"abc".len()`, `new X().y()`): same node types, but the built chain
  links carry **no** positions, no `isBuiltIn`, no `optional`; a bracket literal key here is a bare
  `{type:"StringLiteral", value}` without `raw`/`quoteChar`.

**Internal-function rewrites** (only when the internal function is the first member; `VariableImpl.java:1156-1238`):
- struct literal `{a:1}` -> `ObjectExpression {properties:[Property{key, value, separator}]}`; ordered `[a=1]`
  adds `ordered: true`. Keys: identifier -> `Identifier` (upper case, e.g. `{Foo:1}` gives `FOO`; see §9 item 3), quoted ->
  `StringLiteral`, numbers -> `NumberLiteral`, booleans -> `BooleanLiteral`, interpolated -> `TemplateLiteral` or
  the bare expression (`LDEV6011.cfc`, `LDEV6017.cfc`, `LDEV6028.cfc`). Empty `{}` -> `ObjectExpression`
  with empty `properties` (`EmptyStruct.java:45`).
- array literal `[1,2]` -> `ArrayExpression {elements}`; empty `[]` likewise.
- `new Foo(args)` -> `NewExpression {callee, arguments}`; `callee` is a `StringLiteral` with the component name, or a
  `CastExpression` for `new "#expr#"()`; internal trailing arguments are removed (`LDEV6011.cfc`, `LDEV6018.cfc`).

**Assignments**
- `a = b` -> `AssignmentExpression {operator:"ASSIGN", declaration?:"var", left, right, final?:true}`
  (`Assign.java:343-365`). `var x = 1` -> `declaration:"var"` and `left` = `MemberExpression LOCAL.X` with
  `origin:"var"`; `local.x = 1` has no `declaration` (`LDEV6041.cfc`).
- `"#a#.#b#" = v` (dynamic name string) -> `AssignmentExpression ASSIGN` whose `left` is the string node
  (`TemplateLiteral`), not a member chain (`DynAssign.java:102-115`, `LDEV6014.cfc`).
- Compound: `+=` `PLUS_ASSIGN`, `-=` `MINUS_ASSIGN`, `*=` `MULTIPLY_ASSIGN`, `/=` `DIVIDE_ASSIGN`, `&=`
  `CONCAT_ASSIGN` (`AbsOpUnary.java:233-240`), `%=` `MODULUS_ASSIGN` (`OpVariable.java:81-88`). `\=` has no compound
  name and falls back to `ASSIGN` with `right` = `BinaryExpression INTDIV` (`OpVariable.java:77-78`,
  `cfml/expression/AbstrCFMLExprTransformer.java:880-886`). Anything unmapped would be `UNKNOWN_ASSIGN`.
- `++i`, `i++`, `--i`, `i--` on a variable -> `UpdateExpression {operator:"++"|"--", prefix, argument}`. The dumper
  tells `i++` from `i += 1` by identity of the internal constant one, so `x += 1` stays `PLUS_ASSIGN`
  (`AbsOpUnary.java:243-269`). `++`/`--` on a non-variable becomes `BinaryExpression PLUS/MINUS` with a
  position-less `NumberLiteral 1` (`AbstrCFMLExprTransformer.java:950-965`).

**Operators** (`BinaryExpression.operator`)

| source | operator |
|---|---|
| `+` `-` `*` `/` `\` `%`/`mod` `^` | `PLUS` `MINUS` `MULTIPLY` `DIVIDE` `INTDIV` `MODULUS` `EXPONENT` (`op/OpNumber.java:145-168`; unknown -> `UNKOWN`, sic). Same names under precise math (`OpBigDecimal.java:127`) |
| `&` | `CONCAT` (`OpString.java:146-161`; operands are unwrapped from string casts, `LDEV6018.cfc`; literal concatenations are not folded, `LDEV6022.cfc`) |
| `and`/`&&`, `or`/`\|\|`, `xor`, `eqv`, `imp` | `AND` `OR` `XOR` `EQV` `IMP` (`OpBool.java:160-173`) |
| `eq`/`==`/`is`/`equal`, `neq`/`!=`/`<>`/`is not`/`not equal` | `EQ`, `NEQ` |
| `===`, `!==` | `STRICT_EQ`, `STRICT_NEQ` |
| `lt`/`<`/`less than`, `lte`/`le`/`<=`/`less than or equal to` | `LT`, `LTE` |
| `gt`/`>`/`greater than`, `gte`/`ge`/`>=`/`greater than or equal to` | `GT`, `GTE` |
| `contains`/`ct`, `does not contain`/`nct` | `CONTAINS`, `NOT_CONTAINS` (`OpDecision.java:153-165`; keyword parsing at `AbstrCFMLExprTransformer.java:555-720`) |
| `a ?: b` | `ELVIS` (`OpElvis.java:205-221`). If `a` is a non-null literal the Elvis is dropped and only `a` is emitted (`AbstrCFMLExprTransformer.java:395-396`) |
| (internal fail-safe) | `FAILSAVE` (sic; `FailSafeExpression.java:86`; no constructor call found in this checkout) |

- `UnaryExpression.operator`: `NOT` (`!`/`not`, `OpNegate.java:101`), `NEGATE` (unary `-`), `PLUS` (unary `+`)
  (`OpNegateNumber.java:111`, `LDEV6018.cfc`); `prefix` is always `true`.
- Ternary `a ? b : c` -> `ConditionalExpression {test, consequent, alternate}` (`OpContional.java:89-111`,
  `LDEV5977.cfc`).
- Precedence/associativity is whatever the parser built; binary trees are left-nested for chains.

**CastExpression** `{typeAnnotation, argument}`: inserted where the compiler coerces an expression to a type:
`"boolean"`, `"int"`, `"number"`, `"string"`, or another type name (`CastOther.java:558`). Seen for bracket keys,
typed tag attributes, `cfquery` output, dynamic `new`. Casts of literals are normally folded into the literal.

### 4.5 Literals

- **StringLiteral** `{value, raw, quoteChar?}` (`LitStringImpl.java:235-255`):
  - `value` - decoded string (`''`/`""` and `##` unescaped).
  - `raw` - for template text: the exact source slice. Otherwise, re-generated: `"` + value with `#` doubled and
    `"` doubled + `"`, i.e. always double-quoted even for single-quoted source (`LDEV5981.cfc`:
    `x = 'Susi';` has `raw == "\"Susi\""`, `quoteChar == "'"`). A null value gives raw `null`.
  - `quoteChar` - `"` or `'` only when the literal came from a quoted string in source; absent for template text,
    unquoted attribute values, docblock-derived values, shorthand/synthetic values, function return-type keywords
    (`LDEV6015.cfc`).
- **TemplateLiteral** (interpolated string `"a#b#c"`; `OpString.java:112-143,169-196`): `quoteChar`, `quasis[]`
  (the literal pieces as `StringLiteral`s without `quoteChar`), `expressions[]` (the `#...#` expressions, string casts
  removed). Unlike ESTree there is no guarantee of `quasis.length == expressions.length + 1`: empty pieces are
  simply absent, so `"#a#b"` has quasis `["b"]` and expressions `[a]`; interleaving order is only recoverable
  from positions. Every quasi's `start` is the opening quote of the whole string
  (`AbstrCFMLExprTransformer.java:1147-1189`). A string that is only `"#x#"` collapses to the bare expression
  (`Identifier X`, no `TemplateLiteral`, no `quoteChar`; `LDEV6017.cfc`, `LDEV6018.cfc`).
- **NumberLiteral** `{raw, value}`: `raw` = source digits as written (`"1"`, `"1.5"`), `value` = a big-decimal number
  (serialises as a JSON number) (`LitNumberImpl.java:65-92,162-167`). A negative key `-1` in a struct is reported
  as `NumberLiteral -1` (`LDEV6028.cfc`) - the sign is folded. The same holds anywhere: probed on Lucee 7.1.2.195,
  `x = -1` and `y = - 2.5` give `NumberLiteral` with raw `"-1"` and `"-2.5"`, while `-a` stays a `UnaryExpression`.
- **IntegerLiteral** / **LongLiteral** `{value}` (probed: ordinary source, even `12345678901` or a numeric `switch`, gives `NumberLiteral`; see §9 item 5): compiler-generated numbers (e.g. native switch, evaluated values),
  no `raw`. Lucee fixed `cachedWithin` to show the source expression instead of an evaluated `LongLiteral`
  (`LDEV6029.cfc`).
- **BooleanLiteral** `{value: true|false}` - no `raw`.
- **NullLiteral** `{}` - the `null` keyword and compiler nulls (bare `cfreturn`).
- **EmptyLiteral** `{}` - the compiler's "empty" placeholder value.
- **StringArrayLiteral** `{value: [strings]}` - internal key arrays built by evaluators (e.g. `isDefined`,
  `structKeyExists` argument rewrites).

### 4.6 Functions

`FunctionDeclaration` (script `function f(){}`), `ClosureDeclaration` (`function(){}` as a value),
`LambdaDeclaration` (`() => x`) share one dumper (`udf/Function.java:736-923`). Keys in order:

| key | notes |
|---|---|
| `name` | node (a `StringLiteral` with the function name); removed for closures and lambdas (`Closure.java:58`, `Lambda.java:58`, `LDEV6034.cfc`) |
| `access` | `PRIVATE` `PACKAGE` `PUBLIC` `REMOTE`; present even when implicit (`toAccess`, `Function.java:941-947`) |
| `accessExplicit` | `true` only when an access **keyword** was written (`LDEV6036.cfc`); probed: an `access="private"` attribute sets `access` but not `accessExplicit` |
| `modifier` | `ABSTRACT` or `FINAL` when present (`Function.java:933-939`) |
| `returnType` | node (usually `StringLiteral`, value `any` when implicit); `explicit: true` added when written as a keyword. Inline keyword (`boolean function f`) -> no `quoteChar`, no position; `returntype="boolean"` attribute -> `quoteChar` and, probed, **no** `explicit`; unquoted `returntype=boolean` -> positioned, no `quoteChar` (`LDEV6015.cfc`, `LDEV6041.cfc`). Probed: closures and lambdas without a return type get `any` with `explicit: true` |
| `returnFormat`, `output`, `bufferOutput`, `displayName`, `description`, `secureJson`, `verifyClient`, `localMode` | nodes, only when given |
| `docblock` | raw `/** ... */` text when the function has a doc comment (kept even if a `hint` attribute exists); absent otherwise; a closure used as a default value does not steal the outer docblock (`LDEV5990.cfc`) |
| `annotations` | from the docblock: `description` + one key per `@tag` (`@return`, `@deprecated`, ...); literal values as plain strings |
| `metadata` | inline custom attributes of the function (not from docblock); an inline `hint="..."` attribute goes here as `metadata.hint` (`Function.java:830-858`) |
| `cachedWithin` | the source expression (`CallExpression createtimespan(...)`, `NumberLiteral`, `StringLiteral`) (`LDEV6029.cfc`) |
| `params` | array of plain structs (no node `type`!): `type` (type node, e.g. `StringLiteral any`, with `explicit:true` if written), `name` (node, `StringLiteral`), `required`, `defaultValue`, `displayName`, `hint` (nodes; each omitted when absent). Docblock `@arg.hint` / `@param` hints fill `hint` without `quoteChar` (`Function.java:889-911`, `LDEV5990.cfc`, `LDEV6015.cfc`) |
| `body` | `BlockStatement`; probed: an abstract function or an interface member (no body in source) gets an empty `BlockStatement`; for `type="java"` functions (not compiled in AST mode) it also carries `raw` = the Java source (`Function.java:913-922`, `LDEV5985.cfc`) |

Tag `<cffunction>` is **not** a `FunctionDeclaration` (see 4.3).

### 4.7 Comments and doc comments

- `<!--- --->` tag comments: dropped, no ghost node (`LDEV6038.cfc`); nested tag comments are supported by the
  skipper (`CFMLTransformer.java:549-571`).
- `//`, `/* */` script comments: skipped by the script/expression parser, never emitted.
- `/** */` doc comments: only as `docblock` + `annotations` on `FunctionDeclaration` and on the `component`/
  `interface` tag (`TagBase.java:254-280`; parser `cfml/script/DocCommentTransformer.java`).
- `<!--- ... --->` inside a script string is preserved as string content when parsed in script mode
  (`LDEV6006.cfc`).

### 4.8 Normalisations Lucee applies

- Identifier/key upper-casing (dotNotationUpperCase). Scope prefixes canonicalised to upper-case names; `var` ->
  `LOCAL`. No `raw` original spelling on identifiers (planned, skipped tests in `LDEV6041.cfc`).
- String `raw` re-quoted with `"` for non-template strings.
- Word operators and symbol operators map to the same operator name (`eq` and `==` both `EQ`).
- Switch `default` moved last.
- Adjacent template text merged (under 1024 chars).
- Literal casts folded; a literal left operand of `?:` drops the Elvis.
- Tag names lower-cased from the library; `fullname` keeps the script shorthand vs `cf` prefix distinction.

### 4.9 AST-mode differences from the normal compile

"AST mode" is flagged on the page when unknown tags are allowed (`CFMLTransformer.java:437-440`). In this mode
Lucee: allows unknown tags (4.3); always parses attribute values as expressions (`CFMLTransformer.java:1380-1384`);
snapshots tag attributes before evaluators run and omits evaluator defaults (`CFMLTransformer.java:831-834`,
`TagBase.java:167-171`); does not hoist a component out of `cfscript` (`evaluator/impl/Component.java:91`);
does not rewrite `cfquery` bodies (`evaluator/impl/Query.java:61`); does not compile Java functions
(`AbstrCFMLScriptTransformer.java:1355-1372`); keeps separate static blocks (`Static.java:93-101`); skips the
"file must contain a component" check (`CFMLTransformer.java:302-307`).

## 5. Positions

- Struct form: `{line, column, offset}` (`bytecode/statement/StatementBase.java:136-155`,
  `bytecode/expression/ExpressionBase.java:105-129`).
- `line`: 1-based.
- `offset`: 0-based index into the source as a Java `char[]`, i.e. **UTF-16 code units**, not bytes and not code
  points. `end` is exclusive (`"Susi"` spans 0..4).
- `column`: computed as `offset - (index of the newline that ended the previous line)`
  (`transformer/util/SourceCode.java:846-848`). So on line 1 columns are **0-based** (first char column 0), but on
  every later line the first character is column **1**. A `\n`, a lone `\r`, or a `\r\n` pair each end a line;
  for `\r\n` the recorded break index is the `\n` (`SourceCode.java:73-90`). The line-break character itself
  belongs to the line it ends. (Lucee's tests only check single-line columns and one multi-line `line` value, so
  the later-line rule is derived from source - verify against a live engine.)
- Wrapped script files (`.cfs`, script `.cfc`): the wrapper length is subtracted from offsets, and from columns on
  line 1 only, so positions refer to the original file (`Position.java:35-49`, `CFMLTransformer.java:182,197`).
- What a node's span covers (from `astFromString.cfc` expectations):
  - tag: from `<` to just after the closing `>` of the end tag (`<cfloop ...></cfloop>` 0..44, `<cfscript>...</cfscript>` 0..29);
  - script statement expression: excludes the trailing `;` (`a.b.c=d;` at 10..17);
  - assignment `left`/`right`: each expression's own span; call arguments likewise;
  - attribute value: includes the quotes (`from="1"` value at 13..16);
  - `NamedArgument` has no span; its `name` and `value` have their own;
  - `#expr#` output: the `ExpressionStatement` starts just after the opening `#` and ends at the closing `#`
    (exclusive) (`CFMLTransformer.java:628-634`);
  - template text: `start` is computed as `end - decoded length`, so with `##` escapes inside `cfoutput` the start
    is off by one per escape (`CFMLTransformer.java:627,665-668`) - quirk;
  - quasis of a `TemplateLiteral` all start at the string's opening quote.
- Quirks found by comparing the conformance goldens with our parser (Lucee 7.1.2.195); none of these positions
  is compared (§8.5):
  - an expression's `end` takes the whitespace after it (`x = 1`: `Identifier X` is 0..2; `1 + 2`: the `1` ends
    after the space), and the comments there too (`<cfset b = 1 /* note */ >`: the `1` ends before the `>`);
  - a member chain or a call on one ends where its **first** name ends (`a.b.c = d`: the left side is 0..1;
    `a.b().c()` ends at 1), plus whitespace;
  - a script statement starts after its keyword: `if (`, `for (`, `switch (`, `while (` start at the test,
    `try` and a static block at the `{`, `return` after the word; a script tag after its name (`abort;`,
    `param name=…`) or after `cfname(` in the call form; a labelled loop after `label: for (`; a static block is
    zero width;
  - a struct or array literal starts after its `{` or `[`; a ternary starts at its alternate; a `TemplateLiteral`
    and a string that is only `"#x#"` have shifted ranges; a bare variable statement (`foo;`) ends after the `;`;
    `new Foo(…)` ends early;
  - `var x = 1` puts the `var` inside the left side's range (also in `<cfset var x = 1>`);
  - in a template, a tag that could have an end tag and has none (`<cfdump var="#x#">`, `<cfUnknown a="1">`
    without `</cfUnknown>`) ends after its **name**, not at its `>`. Tags with a body, self-closing tags and tags
    that can't have a body (`<cfset …>`) end after their last `>`.
- Nodes without positions: inner member-chain links, `NamedArgument`, `Property`, `Attribute`, `SwitchCase`,
  `CatchClause`, nested else-if `IfStatement`s, ordinary `BlockStatement` bodies, `ExpressionInvoker` chains,
  synthetic literals (shorthand attributes, implicit return types, the `1` of `++` on non-variables). The root takes
  the first/last positioned child.

## 6. Errors

- No partial trees. Any parse error propagates as a CFML exception: the compiler's template exception is converted
  to a page exception and thrown (`PageContextImpl.java:4146-4162`). Typical messages: `Syntax Error, Invalid
  Construct`, `Invalid Syntax Closing [#] not found`, `Invalid Syntax Closing ["] not found`, `missing terminating
  [#] for expression`, `no end comment found`, `missing closing tag indicator [` ``` `]`, `a try statement must have
  at least one catch statement` (`AbstrCFMLExprTransformer.java:1099,1146,1181`, `CFMLTransformer.java:557,635`,
  `AbstrCFMLScriptTransformer.java:2227,2733`). The exception carries the source line like any compile error.
- Argument errors: wrong argument count and invalid `mode` (function exceptions, section 2); unmappable path.
- Not errors in AST mode: unknown tags, a `.cfc` without a component, tag attribute validation that depends on
  evaluators that AST mode skips. Some tag-library checks still apply (e.g. minimum attribute count,
  `CFMLTransformer.java:1150`).
- For `.cfc` files a failed tag parse is retried as script before throwing (`CFMLTransformer.java:219-225`).

## 7. What Lucee's own tests cover

`test/functions/astFromString.cfc` (241 lines) - exact JSON for: bare text `Susi`; `<cfloop from="1" to="10"
index="i"></cfloop>`; `<cfscript>a.b.c=d;</cfscript>`; `a.b.c=d.e`; `a.b.c=d(1,true,"")`; `variables.a=url.a`;
positional and named arguments; unknown tags (self-closing with/without slash, with body, inside a markdown
fence in cfscript); script tags in legacy (`loop from=1 ...{}`) and function (`cfloop(...) {}`) style; explicit
`mode="tag"`; invalid mode. Its `compareAST` helper compares structs both ways (missing and extra keys) and arrays
by length and order - a useful model for our harness.

Ticket tests (45 files, label `ast`; `LDEV5839` is skipped entirely):

| ticket | topic |
|---|---|
| 5437 | `astFromPath` with `../` and absolute paths outside mappings |
| 5836 | `isBuiltIn` on BIF calls vs UDF/method calls and on core vs custom tags |
| 5839 | (skipped) script component passed to `astFromString` in tag mode |
| 5898 | `for(;;)` with missing init/test/update |
| 5969 | `cffunction`/`cfargument` keep all (incl. custom) attributes |
| 5975 | method names kept in chained calls |
| 5977 | ternary alternate vs consequent |
| 5978 / 5979 / 5980 | hidden evaluator arguments not shown (`queryExecute`, `isDefined`, `dump`, `throw`) |
| 5981 | template text `raw`, `##` handling, quoted vs unquoted `raw`/`quoteChar` |
| 5982 | internal `id`/`_id` attributes of `cflock`/`cfcache` not shown |
| 5983 | HTML comments between `cfargument`s not duplicated |
| 5984 | escaped `##` round-trip through `raw` |
| 5985 | `type="java"` functions: no crash, `body.raw` |
| 5986 | `TagIsland` node, no backtick text |
| 5987 | arrow function containing `thread` |
| 5989 | `#expr#` in attributes parsed as expressions |
| 5990 | param `hint`/`defaultValue`, `returnFormat`, `docblock`, `annotations`, `metadata`, component docblocks (one `xit`) |
| 6006 | `<!---` inside script strings; component at root |
| 6007 | component inside `<cfscript>` in `.cfc` at root; function inside component body |
| 6008 | `cfquery` body not evaluated (`PreserveSingleQuotes` kept) |
| 6009 | root metadata keys |
| 6011 | `ObjectExpression`/`ArrayExpression`/`NewExpression`, `ordered`, `separator` on properties/args/attributes, `::` static access |
| 6013 | `computed` for bracket vs dot |
| 6014 | dynamic-name assignment `"#a#.#b#" = v` |
| 6015 | `quoteChar` rules, return-type forms, `param` shorthand (two `xit`) |
| 6016 | static blocks: `static`, `final`, no merging, positions |
| 6017 | interpolated struct keys as `TemplateLiteral` |
| 6018 | no cast wrappers in concat, unary plus, `INTDIV`, `optional` chains, compound operators, `UpdateExpression` |
| 6019 | unquoted / colon function attributes after `)` |
| 6022 | literal concatenation not folded |
| 6024 | nested computed member access in scope |
| 6027 | attribute order preserved |
| 6028 | struct key node type independent of `:` vs `=` |
| 6029 | `cachedWithin` source expression |
| 6030 | loop `label`, `cfbreak`/`cfcontinue` labels, `cfreturn expr` |
| 6031 | `cfimport` prefix custom tags (name, namespace, nesting, no `__custom_tag_path`) |
| 6032 | boolean attribute values, naked attributes, `throw (message=...)` |
| 6034 | closures/lambdas have no `name` |
| 6035 | `fullname` for shorthand vs `cf`-prefixed script tags |
| 6036 | no default attributes (`property` without `type`), `accessExplicit`, `returnType.explicit` |
| 6038 | no ghost nodes for `<!--- --->` |
| 6041 | `declaration:"var"`, implicit vs explicit types; skipped: identifier `raw`, `ScopeIdentifier` (probed: not produced; scopes are plain upper-case `Identifier`s, e.g. `variables.y` is `MemberExpression` of `Identifier VARIABLES` and `Identifier Y`) |
| 6078 | uses `astFromPath` only to dump artifacts; tests bytecode line numbers, not AST |

Most ticket tests check a few fields of a sub-tree; only `astFromString.cfc` checks whole trees.

## 8. Conformance-test guidance

### 8.1 Harness

1. Run a pinned Lucee 7.0.x (record the exact build; the format changed across 7.0.0-7.0.1 with each LDEV fix) with
   default settings: `dotNotationUpperCase = true`, `handleUnquotedAttrValueAsString = true`, default scope
   settings. Fail the run if the root metadata differs.
2. For each fixture, call `astFromString(src, mode)` (prefer this over `astFromPath` so positions are relative to a
   known string and no file-type heuristics apply; use `astFromPath` separately for `.cfc`/`.cfs` detection tests)
   and store `serializeJSON(var: ast, compact: true)` as a golden file. Generate goldens offline; tests must not
   need a running engine.
3. Our parser gets an adapter `toLuceeShape(ourTree)` that emits the same vocabulary. Do not bend our internal
   tree to Lucee; map at the edge.

### 8.2 Stable fields (compare structurally)

- `type` of every node; array lengths and order of `body`, `attributes`, `arguments`, `elements`, `properties`,
  `cases`, `handlers`, `params`, `quasis`, `expressions`.
- `operator`, `prefix`, `computed`, `optional`, `static`, `ordered`, `declaration`, `final`, `label`, `separator`,
  `accessExplicit`, `explicit`.
- Literal `value`s (numbers compared numerically), `BooleanLiteral.value`, `StringLiteral.value`, `NumberLiteral.raw`,
  `quoteChar`, template-text `raw`.
- `CFMLTag`: `name`, `nameSpace`, `nameSpaceSeparator`, `fullname`, `appendix`, attribute `name`s.
- Function keys: `access`, `modifier`, `params[].name.value`, presence of `returnType`/`defaultValue`/`hint`.

### 8.3 Fields to ignore or soften

- `isBuiltIn` - depends on Lucee's function/tag library version; compare only when our library snapshot matches,
  otherwise ignore.
- `docblock`/`annotations`/`metadata` exact text - compare after whitespace normalisation, or in a separate suite.
- `raw` of non-template `StringLiteral`s - it is derived (`"` + escaped value + `"`), so it adds nothing; either
  recompute it in the adapter or drop it.
- `IntegerLiteral`/`LongLiteral`/`EmptyLiteral`/`StringArrayLiteral`/`CastExpression` that come from evaluators or
  coercion rather than syntax - allow a "cast-transparent" comparison mode that unwraps `CastExpression` on both
  sides, and keep a strict mode for the cases Lucee tests (bracket variable keys, typed attributes, `cfquery`).
- Whitespace-only template-text `ExpressionStatement`s - optionally filter on both sides (Lucee's own tests do).
- Positions (see 8.5).

### 8.4 Proposed normalisation before diffing

Apply to both trees:

1. Drop keys whose value is null; treat missing and null as equal.
2. Compare struct keys case-sensitively, but compare identifier `name`s and `Identifier`-valued keys
   case-insensitively (or upper-case both) unless the test targets casing; lower-case `CFMLTag.name`.
3. Numbers: compare as decimal values (Lucee's values are big decimals; JSON round-trip may give `1` vs `1.0`).
4. Booleans: accept CFML boolean strings only if a golden was produced with a serializer that stringifies (should not
   happen with `serializeJSON`).
5. Optionally strip whitespace-only text statements and re-merge adjacent text (to absorb the 1024-char merge
   limit).
6. Optionally unwrap `CastExpression` (soft mode).
7. Sort nothing: order is meaningful everywhere except struct key order, which must be ignored.

### 8.5 Positions

- Phase 1: ignore all `start`/`end`.
- Phase 2: compare `start.offset`/`end.offset` only, on node types where Lucee is reliable. Checked against the
  goldens (§5, quirks), those are: literals (`StringLiteral`, `NumberLiteral`, `BooleanLiteral`, `NullLiteral`),
  wherever they stand, attribute values included; a plain `Identifier` (not a link of a member chain), with its
  `end` allowed to take the whitespace and comments after it; and `CFMLTag`s in template code (not in script, where a tag
  starts after its name), with a tag that has no end tag where it could have one ending after its name. Top-level
  script statements, assignment sides and call arguments are **not** reliable (statement starts after keywords,
  member chains ending after their first name). Skip text statements (merge quirk, `##` start quirk), quasis, and
  any node where either side lacks a position.
- Phase 3: compare `line`/`column` by converting both to offsets first (Lucee columns are 0-based on line 1 and
  effectively 1-based elsewhere; our parser should use one consistent convention and convert in the adapter).
- Our offsets must be UTF-16 code-unit indices to match (JavaScript string indices already are).

### 8.6 Fixture ideas

Start with every input in `astFromString.cfc` and the ticket tests listed in section 7 (they are short), then add:
operator table coverage (word and symbol forms), `else if` chains, `switch` with `default` in the middle, `try` with
several catches/finally, interpolated strings with leading/trailing/adjacent `#` parts, CRLF files, non-BMP
characters (offsets), `cfif`/`cfelseif`/`cfelse`, nested custom tags, `cfscript` inside `cfoutput`.

## 9. Open questions

Probes below were run with `pnpm run lucee:probe "<code>" --mode tag|script` (Lucee 7.1.2.195, `astFromString`), on 2027-01-01. Goldens must be recorded with `pnpm run conformance:goldens`, which pins Lucee 7.1.2.195 (item 8).

1. **Root-level behaviour.** **Answered.**
   * Script mode (`"script"`): `sourceType:"script"`, and the source is wrapped internally as `<cfscript>` + source
     + `\n</cfscript>`. A script component at the top level is a plain `CFMLTag` `component` (or `interface`) at
     the top of `body`, with its members in `body.body` (`component { property name="x"; }`).
     `Program.end` is the end of the wrapper (offset = source length + 12, line = last line + 1, column 12).
   * Tag mode: `sourceType:"tag"` always, also when the file holds `<cfscript>` (the `cfscript` is a `CFMLTag`
     `script` with a `BlockStatement` body) or a script component inside `<cfscript>`.
   * Unknown tags: tag mode accepts `<cfunknownthing a=1>x</cfunknownthing>` as a `CFMLTag` with `appendix:""` and
     `<cf_custom>` as `name:"_"`, `appendix:"custom"` (`<cfx_foo>` is `name:"x_"`, `appendix:"foo"`). Script mode
     does **not** accept an unknown word: `unknownthing a=1;` is an error.
2. **Empty input.** **Answered.** In tag mode the empty string gives `{"start":null,"end":null,"type":"Program",
   "body":[]…}`, and `serializeJSON` prints the nulls. In script mode the empty (or blank) source gives `"body":[]`
   with a real `start` (1:0, offset 0) and an `end` at the wrapper's end. Blank input in tag mode (`"  \n "`) is one
   `ExpressionStatement` with a `StringLiteral` of the whitespace.
3. **Letter case.** **Answered from `serializeJSON` output.**
   * `CFMLTag.name`: always lower case, also when written `<CFSET>` or `ABORT;` (`set`, `abort`). `fullname` is
     lower case too (`cfset`, `cfif`, `cfcomponent`) and is missing for script-only tags such as `param` and
     `property`. `nameSpace` is `"cf"`.
   * `Attribute.name`: lower case (`Foo="1"` gives `foo`, `BAZ` gives `baz`, `URL` gives `url`). The attribute of a
     no-name tag is `noname` (lower case).
   * Callee names of built-in functions are **upper case**: `WriteOutput(1)` and `WRITEOUTPUT(2)` both have
     `callee.name` `WRITEOUTPUT`, with `isBuiltIn:true`. A user function `f()` is `F`.
   * `Identifier` names and unquoted struct keys are upper case: `{Foo:1}` has key `Identifier FOO`; a quoted key keeps
     its case (`StringLiteral "Bar"`). Member chains are upper case (`a.Bc.dE` gives `A`, `BC`, `DE`).
   * Function and parameter names stay as written (`FunctionDeclaration.name` is `StringLiteral "f"`).
4. **Columns on line 2+.** **Answered: line 1 is 0-based, later lines are 1-based.** `x=1;\n  y=2;` has
   `y` at `line 2, column 3, offset 7` (the text column is 2, 0-based). The same holds in tag mode
   (`a\n  <cfset y=2>` starts at `line 2, column 3, offset 4`). `offset` is always 0-based. A token at the very start
   of a later line has column 1. The parser must therefore compute `column = offset - lineStart + (line === 1 ? 0 : 1)`
   when it compares with goldens. Also: a statement that is followed by a line break has an `end` at the **start of
   the next line** (`x = 1\r\ny = 2`: the first `end` is line 2, column 1, offset 7, so CRLF counts as two
   offsets, one line break).
5. **Which node types occur.** **Answered for the common forms.** None of these appear from ordinary source:
   `abort;`, `exit;`, `retry;` and `rethrow;` are `CFMLTag` (`abort`, `exit`, `retry`, `rethrow`) and
   `systemOutput("x")` is a plain `CallExpression` (so no `AbortStatement`, `RetryStatement` or
   `SystemOutStatement`); `12345678901` is a `NumberLiteral` (no `IntegerLiteral` or `LongLiteral`); a `switch`
   with numeric cases keeps `NumberLiteral` tests; `isDefined("url.a")` keeps a `StringLiteral` (no
   `StringArrayLiteral`). `EmptyLiteral` **does** occur: the right side of a bare identifier statement (`foo;`,
   `bar.baz;`, and the `else;` case in 02 §8 item 7). `NullLiteral` is `x = null`. `return;` is `ReturnStatement` with
   `argument:null`. `FAILSAVE` never appeared. The parser needs only the types in 04 §4 for tree shapes; the others can
   be left out.
6. **`catch` parameter shapes.** **Answered.** `param` is `{"type":"<string>","name":{Identifier}}`: `type` is a
   plain **string** (`"any"`, `"my.Type"`, `"java.lang.Exception"`, `"x"` from `"x"`), and `catch (e)` gets
   `"any"`. `name` is an `Identifier` node (upper case). The `try` statement has `body`, `handlers[]` and
   `finalizer` (only when present).
7. **Positions.**
   * `FunctionDeclaration.name`, `params[].name`, and the type, `required` and `hint` nodes have **no position**
     (`StringLiteral`/`BooleanLiteral` without `start`/`end`). `defaultValue` has one.
   * `FunctionDeclaration.start` is the position of the `(` after the name (`function f(…) {…}` at offset 0 gives
     `start` offset 10); its `end` is just after `}`.
   * `TemplateLiteral` (`"a#b#c"`): `start`/`end` cover the quotes. Every quasi starts at the opening quote, and each
     quasi ends after the expression that follows it (the last one at the closing quote). For
     `x = "ab#c#de#f#gh";` the quasis run 4 to 9, 4 to 14 and 4 to 18, and the expressions `C` and `F` have their own
     exact ranges (8 to 9 and 13 to 14).
   * `TagIsland`: `start` is just after the opening backticks, `end` just after the closing ones (offsets 10 and 42
     for a fenced block that starts at offset 7). An island inside `<cfscript>` in a tag file has the same layout (offsets 14 and 26 for
     `"<cfscript>\n```<b>hi</b>```\n</cfscript>"`).
8. **Version.** The goldens pin Lucee 7.1.2.195. Whether later 7.x builds implement the features that are skipped
   in the Lucee tests (`raw`, `ScopeIdentifier`, concise vs block arrow) is **open**: re-record the goldens and
   compare when Lucee is upgraded.

Other behaviour found while probing:

* Shorthand tags: `param` and `property` don't keep source order (probed). `param` gives the shorthand
  attributes first (`name`, `type`, then the `= default`), then the named attributes in **reverse** source order:
  `param name="x" default=1;` gives `default`, `name`; `param string a = "b" max=3 min=1;` gives `name`, `type`,
  `default`, `min`, `max`. `property` gives the named attributes in source order, then `name` and `type`:
  `property string a default="x" required=true;` gives `default`, `required`, `name`, `type`. Other script tags
  keep source order. `include "a.cfm"` gives the attribute `template`, `import a.b.c;` the attribute
  `path`. `abort "msg"` gives `showerror`, `throw "x"` gives `message`, `continue a` gives `label`.
* A tag written with a trailing `/` (`<cfoutput/>`) gets an **empty body** block, and `<cfset x=1/>` has none.
  A CFML comment `<!--- … --->` never becomes a node, but an HTML comment `<!-- … -->` is text.
* Text in tag mode keeps `#` escapes in `raw` (`a ##b## c` for the source `a #b# c` outside `cfoutput`); inside
  `<cfoutput>`, `#x#` is an `ExpressionStatement` over `CastExpression string(Identifier X)`, and `##` is the text
  `#`.
