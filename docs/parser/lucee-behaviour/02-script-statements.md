# 02 — CFScript statements and declarations (behavioural specification)

Status: clean-room behavioural description of how Lucee (commit 9276b44) parses
the *statement layer* of CFScript. It is written for implementers of a new
TypeScript parser who must not read Lucee's source. Everything below is my own
description. The grammar notation, tables and examples were written for this
document. Citations in the form `File.java:line` let reviewers check a claim;
unless a path is given, files are in
`core/src/main/java/lucee/transformer/cfml/script/`.

Abbreviations used for the cited files:

| Short name | Path (under `core/src/main/java/`) |
|---|---|
| `Script` | `lucee/transformer/cfml/script/AbstrCFMLScriptTransformer.java` |
| `ScriptEntry` | `lucee/transformer/cfml/script/CFMLScriptTransformer.java` |
| `DocC` | `lucee/transformer/cfml/script/DocComment.java` |
| `DocCT` | `lucee/transformer/cfml/script/DocCommentTransformer.java` |
| `Expr` | `lucee/transformer/cfml/expression/AbstrCFMLExprTransformer.java` |
| `Tag` | `lucee/transformer/cfml/tag/CFMLTransformer.java` |
| `Src` | `lucee/transformer/util/SourceCode.java` |
| `TLTS` | `lucee/transformer/library/tag/TagLibTagScript.java` |
| `TLT` | `lucee/transformer/library/tag/TagLibTag.java` |
| `TLD` | `resource/tld/core-base.tld` |
| `FDF` | `lucee/transformer/cfml/script/java/function/FunctionDefFactory.java` |
| `EvComp` | `lucee/transformer/cfml/evaluator/impl/Component.java` |

---

## 1. Overview

### 1.1 What this layer does

Lucee's script parser is a hand-written, **scannerless**, backtracking,
recursive-descent parser. There is no separate tokenizer: every rule looks at
the raw character stream directly, often tries an alternative, and rewinds the
cursor when the alternative fails. The statement parser is a subclass of the
expression parser (`Script:118`), so statements and expressions share one
cursor and one mutable parse state. The parse state includes the current
context, the pending doc comment, whether the parser is inside a function,
whether it is inside a component or interface, and so on.

A faithful re-implementation therefore has to copy the **order in which
alternatives are tried**. It also has to copy the **rewinding behaviour**,
because several constructs are only recognised after a longer try fails (for
example, tags-in-script fall back to expression statements).

### 1.2 Where script is entered

Script is parsed in these situations:

1. The body of a `<cfscript> … </cfscript>` tag. The tag library marks
   `cfscript` as *tag-dependent* and names the script transformer as its body
   transformer (`TLD:9793-9798`). The script parser runs until, at the start of
   a root-level statement, it sees `</` followed by optional spaces and the
   surrounding tag's full name (for example `cfscript`) (`Script:2746-2750`).
   The tag parser then expects the closing tag. If it doesn't find one, it
   reports an "invalid construct" error (`Tag:876-884`).
2. **`.cfs` script files.** The whole file is wrapped in a synthetic
   `<cfscript>`…`\n</cfscript>`. The wrapper's length is recorded as a source
   offset, so positions still refer to the original file (`Tag:174-184`).
3. **`.cfc` files with no tags.** If a component file contains no `<cf` or
   `</cf` at all, or if after leading whitespace, `//` comments and `/* */`
   comments it starts with one of the forms below, it is also wrapped in a
   synthetic `<cfscript>` (`Tag:186-203`, `Tag:317-357`):
   * `component` followed by whitespace, `{` or the end of the file
   * `interface` followed by the same
   * `abstract` or `final`, then whitespace, then `component`
   * `import` followed by whitespace

   A BOM (U+FEFF) is skipped.
4. **`.cfc` retry.** If a `.cfc` parsed as tags fails, or produces a page with
   no component, it is parsed again wrapped as script. If the retry doesn't
   produce a component either, the original tag-mode error is reported
   (`Tag:222-300`).
5. **Tag islands** inside script (```` ``` ````) switch back to tag mode
   (§4.20).

When the parser enters script mode, the state is initialised as follows
(`ScriptEntry:31-68`):

* `<` is allowed as an operator.
* The parser is not inside a function.
* The terminator tag name is the surrounding tag's name.
* The parser is marked as inside a component (or interface) if the page is
  already known to be one, **or** if the file extension is a component
  extension, even when the script is a literal `<cfscript>` block inside it.

### 1.3 Result shape

The root of a script block is a *script body*: an ordered list of statements.
Statement node kinds that this layer produces:

* condition (if / else-if / else)
* while, do-while, for, for-each
* switch, try/catch/finally, return
* expression-as-statement
* function declaration (named). A closure or lambda is an expression.
* tag nodes (every tag-in-script, including `break`, `continue`, `include`,
  `abort`, `property`, `param`, `component`, `interface` and `static`)
* tag island

Several constructs that look like keywords (`break`, `continue`, `rethrow`,
`abort`, `exit`, `include`, `import`, `throw`, …) are **not** grammar keywords.
They are entries in the tag library that carry a `<script>` descriptor, and
they are parsed by the generic tag-in-script machinery (§5).

### 1.4 Dialects and version flags

This commit has **no** CFML-vs-Lucee dialect switch in the transformer.
Searching the transformer tree for "dialect" finds nothing. The behaviour
toggles that affect parsing are:

| Flag | Effect on the statement layer |
|---|---|
| `ast` mode (`Data.ast`) | Components stay where they are written instead of being moved to the page root (`EvComp:94-106`). Java-function bodies are captured as raw text and not compiled (`Script:1355-1375`). Tag attributes are snapshotted before evaluators change them (`Script:2506-2508`). |
| `settings.dotNotationUpper` | Expression layer only (identifier case). |
| `settings.ignoreScopes` | Expression layer only. |
| processing directives | `pageencoding`, or `processingdirective` with `pageencoding=`/charset, restart the whole parse with the new charset. A new parser can treat the directive as an ordinary tag node and handle the charset out of band (`Tag:207-221`). |

Behaviours tied to specific tickets (LDEV numbers) are noted where they apply.
They are all present in this commit.

---

## 2. Lexical rules specific to script

### 2.1 Character classes and case

The source is kept in two views: the original text, and a lower-cased copy in
which **CR, LF, CRLF and TAB are all replaced by a single-character space**
(`Src:63-103`). Nearly every keyword test runs against the lower-cased view,
so:

* **All keywords, tag names and attribute names are case-insensitive.**
* **"Whitespace" means exactly space, tab, CR and LF.** Form feed, NBSP and
  other Unicode spaces are *not* whitespace for the parser. One exception: the
  single-attribute tag check uses a general Unicode whitespace test
  (`Script:2272`).
* When a pattern below shows a keyword followed by one space (for example
  `"else "`, `"property "`, `"param "`, `"try "`), that space matches **any
  one** of the four whitespace characters, including a newline.
* "Optional spaces" (written `_` below) means zero or more of the four
  whitespace characters. Comments are *not* skipped there unless the text says
  so.
* `__` means "skip whitespace and comments" (the `comments()` routine,
  `Expr:2210-2215`).

Identifier characters (`Expr:1901-1915`, `Src:228-251`):

```
ident-start = "a".."z" | "A".."Z" | "_" | "$" | "€" | "£"
ident-part  = ident-start | "0".."9"
identifier  = ident-start { ident-part }
```

Tag names and tag attribute names use a **different, stricter** identifier
(`Tag:1436-1451`):

```
tag-ident-start = letter | "_"
tag-ident-part  = letter | digit | "_" | "-" | [":" when colons are allowed]
```

So a tag attribute may be named `data-x`, and where colons are allowed it may
be named `xmlns:foo`. A script variable can't be named either way.

### 2.2 Comments

Comments are skipped wherever the grammar says `__`. That is at almost every
token boundary, but **not** inside dotted names read by the *declaration
scanner* (§3.3), which only skips plain whitespace.

| Form | Rule | Notes |
|---|---|---|
| `// …` | Runs to the end of the line. The line break is consumed. | `Expr:2265-2268` |
| `/* … */` | Not nested. An unclosed block comment is a hard error, reported at the character after the opening `/*`. | `Expr:2236-2257` |
| `/** … */` | Same as a block comment, but when it is read **outside a function body** it becomes the *pending doc comment* (§6). | `Expr:2241,2252-2255` |
| `<!--- … --->` | CFML tag comments are also accepted inside script. They **nest** (`<!--- a <!--- b ---> c --->` is one comment). Back-to-back tag comments are consumed together. An unclosed one is a hard error. | `Expr:2228`, `Tag:549-572` |

`/**/` counts as an (empty) doc comment, because the character after `/*` is
`*`.

Comments matter in two places:

* **Doc comments** attach metadata to the next declaration (§6).
* **Line-break sensitivity.** Statement termination (§2.4) asks whether a line
  break comes *immediately* before the current token, looking back over spaces
  only. A `//` comment ends by consuming its newline, so `x = 1 // note` on a
  line by itself is terminated. A `/* */` comment that ends right before the
  next token hides any newline it contains.

  Example: in `x = 1 /* … multi-line … */ y = 2` the statement `x = 1` is
  **not** terminated, and the parser reports a missing-terminator error.

### 2.3 Keywords and reserved words

Lucee has **no reserved-word table** for script statements. A word behaves as
a keyword only when the statement dispatcher (§3.1) tries its rule before the
expression rule and the rule's lookahead matches. So most "keywords" can still
be used as variable names in some positions.

| Word | Recognised as a statement when… | Still usable as an identifier? |
|---|---|---|
| `if`, `while`, `for`, `switch` | followed by `_ "("` | Yes, when not followed by `(`: `if = 1` and `for.x = 2` work. `if(1)` is always an if statement. |
| `do` | followed by `{`, whitespace or `/` | `do = 1`? The do rule matches (`do` + space), then fails inside the body (see §7). |
| `else` | only right after an if or else-if body | Elsewhere it is an ordinary name. |
| `try`, `finally` | followed by `{`, whitespace or `/` | `try = 1` matches `try `, then fails. Avoid. |
| `catch` | only after a try body, `catch _ "("` | |
| `case` | inside a switch body: `case` not followed by a letter or `_` | |
| `default` | inside a switch body: `default _ ":"` | |
| `function` | anywhere in the first 6 words of a declaration (§4.9) | As a name it is rejected by the declaration scanner. |
| `return` | `return` not followed by a letter, digit or `_` | `returnValue = 1` is fine. |
| `var` | the expression layer reads `var` + identifier as a local declaration | An identifier named `var` isn't possible if another identifier follows it. |
| `static` | `static _ "{"`, or inside a declaration prefix | `static.x = 1` is a scope access (expression layer). |
| `component` | optionally preceded by one modifier word, then followed by whitespace, `;` or `{` | `component = 1` works (see the tag validity rule, §5.2). |
| `property` | only directly in a component body, followed by whitespace | |
| `param` | `param` followed by whitespace | Falls back to an expression when the param parse fails. |
| `new` | the expression layer (`new component {…}` is an inline component) | |
| `in` | only between the left side of a for header and the collection | |
| `required`, `final` | at the start of a function argument | |
| `private` `package` `public` `remote` `final` | at the start of an expression statement in a component or static body (§4.18) | |
| every script-enabled tag name (§5.5) | tag name + whitespace / `;` / `{`, but not `name _ =` or `name _ (` | `lock.x = 1`, `lock = 1` and `http("x")` are expressions. |

Keyword matching **never** enforces a word boundary unless the text says so.
Examples of the consequences:

* `elseif (x)` is accepted as `else if`.
* `iffy(1)` is not an if statement, because `if` must be followed by `(`.
* `case1:` is accepted as `case 1:` (digits may follow `case`).

### 2.4 Statement terminators (semicolons and line breaks)

Most simple statements end with the shared **terminator check**
(`Script:2608-2628`). After skipping comments, the check succeeds when any of
these is true, in this order:

1. the current character is `;` (it is consumed);
2. only if the construct allows empty braces: `{ __ }` (consumed);
3. only if the construct allows line breaks: a line break comes immediately
   before the current position (looking back over spaces only);
4. the script is finished (`</cfscript…` is next);
5. the current character is `}` (not consumed).

Otherwise the parser reports that a `;` or a line break is missing after the
expression.

This gives **line-based optional semicolons**. It is stricter than JavaScript's
automatic semicolon insertion: there is no "restricted production" logic, and
no rule that the next token must be unable to continue the expression. The
*expression* parser decides where an expression ends. The terminator check
only runs after it, and the expression parser greedily continues across line
breaks.

```cfml
a = 1
b = 2          // OK: line break ends "a = 1"
c = 3; d = 4   // OK
e = 5 f = 6    // error: missing terminator after "e = 5"
g = h
(1)            // parsed as g = h(1), because the expression continues across the newline
```

Which constructs use which variant:

| Construct | `;` | empty `{}` | line break | Source |
|---|---|---|---|---|
| expression statement | yes | no | yes | `Script:2576` |
| `return expr` | yes | no | yes | `Script:2207` |
| bare `return` | yes | no | **no** (see §4.11) | `Script:2204` |
| `property …` | yes | no | yes | `Script:1857` |
| `param …` | yes | yes | yes | `Script:2043` |
| body-less tags (both forms) | yes | yes | yes | `Script:1635,1759,2380` |
| `cfX` with no parentheses | yes | no | **no** | `Script:1695` |

An isolated `;` is an **empty statement** that produces nothing
(`Script:233-235`). The dispatcher does report that it saw a semicolon. This
flag matters for tag bodies (§5.4).

---

## 3. Grammar

### 3.1 Notation

* `"x"` is a literal. Case-insensitive unless stated.
* `_` means optional spaces (no comments). `__` means optional spaces and
  comments.
* `WS` means exactly one whitespace character (space, tab, CR or LF), which is
  consumed. After it, parsing continues with `__`.
* `{ X }` means zero or more. `[ X ]` means optional. `|` means ordered choice:
  **the first alternative that matches wins**, with backtracking.
* `&X` is a positive lookahead (nothing is consumed). `!X` is a negative
  lookahead.
* `TERM`, `TERM_NL`, `TERM_BRACE` are the terminator-check variants from §2.4.
* `Expression` is the expression layer's entry point (spec file 01 / the
  expression spec). `BoolExpression` is the same, coerced to boolean.

### 3.2 Statements

```ebnf
ScriptBody      = { __ Statement } __ ( &"</" __ SurroundingTagName | EOF ) ;
                  (* at the root a stray "}" also stops the loop, which then fails in the tag parser *)

StatementList   = Statement { __ Statement } ;             (* stops before "}" *)

Statement       = __ (                                     (* order is significant; Script:224-259 *)
                    ";"                                    (* empty statement *)
                  | IfStatement
                  | PropertyStatement                      (* only in component context *)
                  | ParamStatement
                  | FunctionDeclaration
                  | WhileStatement
                  | DoWhileStatement
                  | ForStatement
                  | ReturnStatement
                  | SwitchStatement
                  | TryStatement
                  | TagIsland
                  | StaticBlock
                  | ComponentDeclaration
                  | ScriptTagStatement                     (* generic form, §5 *)
                  | CfTagCallStatement                     (* cfXxx(...) form, §5 *)
                  | Block
                  | ExpressionStatement ) ;

Block           = "{" __ [ StatementList ] __ "}" ;

IfStatement     = "if" _ "(" BoolExpression ")" Statement
                  { __ ElseIf } [ __ Else ] ;
ElseIf          = "else" __ "if" _ "(" BoolExpression ")" Statement ;
Else            = "else" ( &"{" | WS | &"/" ) Statement ;

WhileStatement  = [ Label ] "while" _ "(" BoolExpression ")" Statement ;
DoWhileStatement= [ Label ] "do" ( &"{" | &WS | &"/" ) Statement
                  __ "while" _ "(" BoolExpression ")" ;   (* no terminator consumed *)
ForStatement    = [ Label ] "for" _ "(" __ ForHead ")" Statement ;
ForHead         = [ Expression __ ] ";" __ [ BoolExpression __ ] ";" __ [ Expression __ ]
                | Expression __ "in" __ Expression __ ;    (* left side must be a variable *)
Label           = DeclName _ ":" __ ;                      (* DeclName: §3.3; dots are possible *)

SwitchStatement = "switch" _ "(" __ Expression __ ")" __ "{" __
                  { CaseClause __ } [ DefaultClause __ ] { CaseClause __ } "}" ;
CaseClause      = "case" !( letter | "_" ) __ Expression(inside-case) __ ":" SwitchBody ;
DefaultClause   = "default" _ ":" SwitchBody ;
SwitchBody      = { __ !( "case" WS | "default" _ ":" | "}" ) Statement } ;

TryStatement    = "try" ( &"{" | WS | &"/" ) Statement __
                  { CatchClause __ } [ FinallyClause __ ] ;   (* at least one catch or a finally *)
CatchClause     = "catch" _ "(" __ CatchHead __ ")" Statement ;
CatchHead       = ( DottedIdent | StringLiteral ) __ Expression   (* type, then variable *)
                | Expression ;                                    (* variable only: type "any" *)
DottedIdent     = identifier { _ "." _ identifier } ;
FinallyClause   = "finally" ( &"{" | WS | &"/" ) Statement ;

ReturnStatement = "return" !( letter | digit | "_" ) __ ( TERM_NOLINE | Expression TERM_NL ) ;

StaticBlock     = "static" _ &"{" Statement ;              (* the Statement is the block *)

ExpressionStatement = [ MemberModifiers ] Expression TERM_NL ;
MemberModifiers = (* only in component or static context, §4.18 *)
                  [ "final" WS __ ] [ ("private"|"package"|"public") WS __ ] [ "final" WS __ ] ;

TagIsland       = "```" TagModeContent "```" ;
```

### 3.3 The declaration scanner (`DeclName`)

Several rules (function prefixes, loop labels, argument types, `param` and
`property` heads) use one helper. It reads a "declaration name" and skips
**spaces only** (no comments) between its parts (`Script:2138-2187`):

```ebnf
DeclName   = identifier { _ "." _ identifier } { _ "[]" } { _ "[" _ KeyPart _ "]" } ;
KeyPart    = '"' { any-char-but-'"' } '"' | "'" { any-char-but-"'" } "'" | identifier(first char may be a digit) ;
```

* The text it returns is normalised. The dotted parts are kept as written,
  each `[]` is appended as `[]`, and each bracketed key is appended as
  `["key"]`.
* Trailing spaces are *not* consumed: the cursor is moved back before them.
* Some callers allow the first identifier to start with a digit (`param`,
  `property`).
* If the rule fails part-way (for example `a.` followed by a non-identifier),
  the scanner returns "nothing". The caller rewinds.

### 3.4 Functions

```ebnf
FunctionDeclaration = DeclPrefix FunctionTail ;
DeclPrefix  = up to six words, see §4.9, exactly one of which (counting from the right) is "function" ;
FunctionTail= __ "(" ArgumentList __ ")" __ [ FunctionAttrs ] FunctionBody ;
FunctionAttrs = { __ AttrName [ __ ("=" | ":") __ Expression ] } ;  (* stops at "{" or ";"; no commas *)
FunctionBody  = Statement                  (* in practice "{" … "}" or ";" *)
              | RawJavaBody                (* when type="java" *) ;

ArgumentList = [ Argument { __ "," Argument } ] ;
Argument     = __ [ "required" __ ] [ "final" __ ] (* the two modifiers in either order, each at most once *)
               DeclName [ __ identifier ]         (* "type name" or just "name" *)
               [ __ ("=" | ":") __ Expression ]  (* default value *)
               { __ AttrName [ __ ("=" | ":") __ Expression ] } ;  (* argument metadata; stops at "," or ")" *)
```

### 3.5 Components, properties, params, tags

```ebnf
ComponentDeclaration = [ ("abstract" | "final") __ ] "component" TagValidity
                       __ MultiAttrs(rtexpr=false, comma=optional) __ Statement(context=component) ;
(* "interface" is an ordinary multiple-form script tag with interface context; see §5 *)

PropertyStatement = "property" WS __ [ DeclName-containing-a-dot ] PropAttrs TERM_NL ;
PropAttrs         = { __ AttrName [ __ "=" __ SimpleValue ] } ;   (* stops at ";" only; no commas *)

ParamStatement    = "param" WS __ [ ParamHead ] ParamAttrs TERM_BRACE ;
ParamHead         = DeclName __ "=" __ Expression                   (* name = default *)
                  | DeclName __ DeclName [ __ "=" __ Expression ]   (* type name [= default] *)
                  | DeclName ;                                      (* name *)
ParamAttrs        = { __ AttrName [ __ "=" __ Expression ] [ _ "," ] } ;  (* stops at ";" *)

ScriptTagStatement = SingleFormTag | MultiFormTag ;      (* §5.2 / §5.3 *)
MultiFormTag   = TagName [ Appendix ] TagValidity __ MultiAttrs __ ( TagBody | TERM_BRACE ) ;
MultiAttrs     = { __ AttrName [ __ "=" __ AttrValue ] [ _ "," ] } ;  (* stops at ";" or "{" *)
TagBody        = Statement(context = the tag's script context) ;
CfTagCallStatement = "cf" TagName ( __ "(" CallAttrs ")" | &TERM_NOLINE ) __ ( TagBody | TERM_BRACE ) ;
CallAttrs      = { __ AttrName [ __ ("=" | ":") __ Expression ] [ _ "," ] } ;   (* stops at ")" *)
```

`AttrValue` is a full `Expression` when the tag's script descriptor has
`rtexprvalue=true`. Otherwise it is a *simple value*:

```ebnf
SimpleValue = StringLiteral | "#" Expression "#"
            | { any-char-but(whitespace | ";" | "{") }     (* must not contain " ' or # *)
```

A bare simple value equal to `true` or `false` (case-insensitive) becomes a
boolean literal. Anything else becomes a string (`Expr:238-256`,
`Expr:2174-2200`).

---

## 4. Per-construct rules

### 4.1 Statement dispatch and context

`Statement` saves the current *context*, sets the context asked for by the
caller, tries the alternatives in the order of §3.2, and restores the context
afterwards. It **always clears the pending doc comment** when it finishes
(`Script:228-259`).

The context codes that matter (`TLTS:31-56`):

* *component* and *interface*: the direct body of those declarations
* *static*: the body of a `static {}` block
* *function*: a function body
* *if*, *else-if*, *else*, *for*, *while*, *do-while*, *switch*, *try*,
  *catch*, *finally*
* the script context of a tag body (*lock*, *loop*, *query*, *savecontent*,
  *transaction*, *thread*, *zip*) or "other"

A nested `Block` does **not** change the context. So `{ { property x; } }`
directly inside a component body is still in component context.

Context is used for:

* `property` (component context only)
* member modifiers on expression statements (component or static context)
* rejecting `static function` in an interface
* error wrapping for component parse failures (§7)

### 4.2 Blocks

`"{"`, then optionally statements, then `"}"`. An empty block `{}` is allowed
and yields no statements. A missing closing brace is a hard error
(`Script:2761-2772`).

### 4.3 `var` and local declarations

`var` is not handled at the statement layer. An expression statement starts
with the expression parser, which recognises `var` followed by an identifier
as a *local-scope declaration*:

* `var x = 1`
* `var local.x = 1`: a leading `local` member is dropped
* `var x`

See `Expr:1824-1837`.

Because this is the expression parser, `var` works inside any expression, not
only at the start of a statement. Probed on Lucee 7.1.2.195: `x = var y = 1`,
`var a = var b = f()`, `f(var y = 1)` and `while ((var c = r.read()) != -1)`
all compile; Lucee's tree shows the inner declaration as an assignment to
`LOCAL.Y` with `declaration: "var"`, and `x = var y` as `LOCAL.Y` with
`origin: "var"`.

The statement layer adds one rule (`Script:2578-2585`): if the **whole
expression statement is a plain variable reference with only dot or bracket
members** (no call, no assignment), it becomes an **assignment of the empty
string**.

```cfml
var x;          // same as var x = "";
foo.bar;        // same as foo.bar = "";
foo();          // stays a call
```

### 4.4 `if` / `else if` / `else`

* `if` must be followed by optional spaces and then `(`. The condition is a
  full expression coerced to boolean, with comments allowed around it. A
  missing `)` is a hard error.
* The then-branch is **one `Statement`**. It doesn't have to be a block:
  `if (a) b = 1;` works.
* After the then-branch, the parser skips comments and then tries `else-if`
  repeatedly.

  An else-if starts with `else`, then comments, then `if`, optional spaces and
  `(`. Because there is no word-boundary check, `elseif (c)` also matches.
  If `if (` doesn't follow `else`, the parser rewinds to before `else` and
  tries a plain `else`.
* A plain `else` must be followed by `{`, one whitespace character, or `/` (a
  comment). **`else;` and `else` directly followed by another character are
  not recognised.** The `if` statement then ends, and `else` is parsed as the
  start of a new statement. Probed: `else;` becomes the "bare variable → empty
  assignment" of §4.3 (`AssignmentExpression` of `Identifier ELSE` with
  `EmptyLiteral`), and `else"x";` is a syntax error ("Missing [;] or [line feed]
  after expression").
* Dangling else binds to the innermost `if`, because the inner if's branch
  parsing consumes the else first.

```cfml
if (x > 1) { a(); }
else if (x == 1) b();
elseif (x == 0) { c(); }     // also accepted
else d();
```

### 4.5 `switch`

* `switch (` expression `)` and then `{`. Comments are allowed between all of
  these.
* Clauses: **any number of cases, then at most one `default`, then any number
  of cases.** A second `default` makes the switch fail at the closing-brace
  check.
* `case` may be followed by anything except a letter or `_`. So `case"x":`,
  `case(1):` and `case 1:` all start a case.

  The case value is a **full, non-constant expression**. A flag is set while
  it is parsed, so the expression layer doesn't treat `:` as a ternary
  continuation or a function listener (`Script:516-538`, `Expr:2067`).
  Non-literal case values (`case someVar:` or `case a & b:`) are accepted by
  the parser.
* The value must be followed by `:`.
* **Case body:** statements until the next clause start or `}`. A clause start
  here means `case` + one whitespace character, `default _ :`, or `}`
  (`Script:563-572`).

  **Trap:** a *later* case written without whitespace (`case"b":`) isn't seen
  as a clause boundary inside the previous body. The parser tries to read it
  as a statement and usually fails. A new parser should accept it, but keep
  this in mind when matching Lucee's errors.
* Fall-through and `break` are runtime semantics. `break` itself is a script
  tag (§5).
* An empty switch `switch (x) {}` is fine.

### 4.6 `while` and `do-while`

* **Label.** Both loops (and `for`) may have a label, parsed as
  `DeclName _ ":" __`. Comments are allowed between the label and the keyword
  (LDEV-34). Because the label is read with the declaration scanner, a label
  like `a.b:` is accepted syntactically. The label is stored on the loop and
  used by `break label` / `continue label`.
* **while:** `while _ (` condition `)`, then one `Statement` as the body.
* **do:** `do` must be directly followed by `{`, one whitespace character or
  `/`. The body is one `Statement`. Then comments, then `while _ (`, the
  condition, and `)`.

  **No terminator is consumed after `)`.** A following `;` is parsed as a
  separate empty statement. A missing `while` after the body is a hard error.

```cfml
outer: while (i < 10) { i++; }
do { i--; } while (i > 0);
```

### 4.7 `for` and `for … in`

After `for _ (` (with an optional label first) and comments:

1. If the next character isn't `;`, the parser reads **one full expression**
   (the "left part"). It may be `var i = 1`, `i = 1`, `var x`, or `x`.
2. If `;` follows, this is a **classic for**. The condition is optional and
   parsed as boolean. The second `;` is mandatory. The update expression is
   optional. Then `)` and one `Statement`. Every part may be empty:
   `for (;;) {}`.
3. Otherwise, if the literal `in` follows (no word-boundary check), this is a
   **for-each**. The collection expression follows, then `)` and one
   `Statement`.

   The left part must be a *variable reference*, possibly `var`-declared.
   Otherwise the parser reports an invalid left side. This check happens
   *after* the body has been parsed, so the error position is at the end of
   the loop.
4. If neither `;` nor `in` follows, it's an invalid for statement.

Only **one comma-free expression** is allowed in each slot. `for (i=1, j=2;…)`
depends on whether the expression layer supports comma expressions. It does
not, so the parser reports an error (confirmed: Lucee fails with "invalid syntax in for statement", see open questions).

What is being iterated (struct keys, array elements, query rows, list items)
is runtime semantics. The parse tree is the same for all of them.

```cfml
for (var i = 1; i <= arrayLen(a); i++) { … }
for (key in myStruct) writeOutput(key);
for (var row in qry) { … }
lbl: for (x in arr) { if (x) continue lbl; }
```

### 4.8 `try` / `catch` / `finally`

* `try` must be directly followed by `{`, one whitespace character or `/`.
  The body is one `Statement`.
* Each `catch _ (`:
  * **Type.** The parser first tries a dotted identifier (spaces allowed
    around the dots). If that fails, it tries a string literal. If neither
    matches, it's a hard error.
  * **Variable.** If `)` doesn't follow the type, the **catch variable is
    parsed as a full expression** (normally a simple name).
  * **One word only.** If `)` immediately follows the first word, the parser
    rewinds and re-reads that word as the *variable*. The type becomes `any`
    (`Script:2702-2709`). The same holds for a dotted name: probed on Lucee
    7.1.2.195, `catch (local.e)` has type `any` and the variable `local.e`.
  * Since the variable is an expression, it may be dotted (`catch (any
    local.e)`) or declared local with `var` (`catch (any var e)`, where Lucee's
    tree shows `LOCAL.E` with `origin: "var"`). `catch (var e)` has the type
    `var` and the variable `e`. All probed on Lucee 7.1.2.195.
  * Then `)` is required, followed by one `Statement` as the body.
* `finally` (same follow rule as `try`), then one `Statement`.
* A try needs at least one catch **or** a finally. Neither is a hard error.

```cfml
try { risky(); }
catch (MyApp.NotFound e) { … }      // dotted type
catch ("database" e) { … }          // string type
catch (any e) { rethrow; }
catch (e) { … }                     // type any, variable e
catch (local.e) { … }               // type any, variable local.e
catch (any var e) { … }             // variable e, declared local
finally { cleanup(); }
```

### 4.9 Function declarations

**Recognition (the declaration prefix)**, `Script:755-927`. At a statement
start the parser reads up to six words, skipping comments between them:

* words 1–4 with the declaration scanner (so dotted or array types such as
  `com.acme.User` or `string[]` count as one word);
* words 5 and 6 as plain identifiers.

It stops at the first position where no word can be read (normally `(`). Then:

1. The **rightmost** word is the function name. If there are no words, or the
   name contains `,` or `[`, this isn't a function. The parser rewinds and
   moves on to the next alternative.
2. The parser scans the remaining words right to left for `function`
   (case-insensitive):
   * The first `function` found must be the word directly before the name.
     If other words come between it and the name, it's a hard "invalid
     syntax" error.
   * A *second* `function` further left is taken as the **return type**.
     (Return type `function` is legal: `function function f()`.)
   * A third `function` is a hard error.
   * If there's no `function` at all, this isn't a function declaration. The
     parser rewinds.
3. From the remaining words, in any order:
   * **Access:** `private`, `package`, `public`, `remote`. The first one sets
     the access. A second access word becomes the return type if there isn't
     one yet. Otherwise it's an error.
   * **Non-access modifiers:** `abstract`, `final`, `static`. Only the pair
     `static` + `final` may be combined (LDEV-3683). Any other repeat or
     combination turns the extra word into the return type, or causes an
     error if a return type already exists.
   * **Any other word** is the return type. A second return-type word is a
     hard error.

   So modifier order is **free**: `string public static function f()` and
   `public static final string function f()` are both valid.
4. Default access is `public`. Whether access was written explicitly is
   recorded (LDEV-6036).
5. **Outside a component or interface,** a function whose name matches a
   built-in function is a hard error. The only exception is for Lucee's own
   library-function sources.

**Head and body** (`Script:1104-1278`):

* `(` is mandatory from this point on, because the parser has committed to a
  function. A missing `(` or `)` is a hard error.
* Arguments: §4.10.
* The pending doc comment is attached to the function. Its hint becomes the
  function's hint and description, and its `@` tags become annotations (§6).
  This happens only for **named** functions.
* **Function metadata attributes** come after `)`. They are a list of
  `name`, `name=value` or `name:value` entries, with **no comma separator**,
  ending at `{` or `;`. Values are full expressions. Details:
  * A value that is a single bare identifier is turned into a string literal
    (`access=remote` is the same as `access="remote"`, LDEV-3963).
  * For names that are *not* one of the known function attributes, the form
    `a:b` with no `=` or `:` after `b` makes a **compound attribute name**
    `a:b` with no value, and the value defaults to `true`
    (`secured:api`). The known attributes are:
    `access`, `output`, `returntype`, `returnformat`, `roles`, `securejson`,
    `verifyclient`, `restpath`, `httpmethod`, `producer`, `consumes`,
    `description`, `displayname`, `hint`, `modifier`, `localmode`,
    `bufferedoutput`, `bufferoutput`, `cachedwithin`, `type`
    (`Script:3007-3034`).
  * For the known names, `:` acts as `=` (`output:false`).
  * A name with no value has the value boolean `true`.
  * The same name twice is a hard error.
  * The `type` attribute, if present, must be a string literal. Otherwise
    it's a hard error. `type="java"` switches to a Java body (§4.21).
* **Interface signatures** (LDEV-1818). In an interface (and not for
  closures), when a line break comes right after `)` and the next token isn't
  `{`, `;` or `name=` / `name:`, the signature ends at the line break. There
  are no attributes and no body. This allows semicolon-less interface method
  declarations.
* **Body:** one `Statement` parsed in *function* context while the
  "inside function" flag is set. Doc comments inside are not collected.
  * `{ … }` is the normal body.
  * `;` gives an **empty body**. This is how abstract functions and interface
    methods are written (`function f();`). Whether a missing body is allowed
    is checked later, not by the parser.

    Because attribute parsing consumes words up to `{` or `;`, writing a
    non-block body (`function f() return 1;`) is not possible in practice.
* **Static functions** are wrapped in a synthetic `static` tag node. That
  makes them static members, and a later pass moves them into the
  component's static body. `static` functions are a hard error in interface
  context.

```cfml
/** Adds two numbers. @a.hint first @b.hint second */
public numeric function add(required numeric a, numeric b = 0) output=false {
    return a + b;
}
private static final string function id() { return "x"; }
abstract function render();
remote any function api() access:remote returnformat=json secured:admin { … }
```

### 4.10 Function arguments

Arguments are parsed left to right, separated by `,`, until `)`
(`Script:956-1101`):

1. **Modifiers.** Optional `required` and/or `final`, in any order, each at
   most once (LDEV-3671). A modifier word only counts as a modifier if
   another word follows it. So `function f(required)` declares an argument
   named `required`.
2. **Type and name.** A word read with the declaration scanner. If the next
   character (after comments) is **not** `)`, `=`, `:` or `,`, that word was
   the **type**, and the **name** is the following plain identifier.
   Otherwise the word is the name and the type is `any`. In that case a name
   containing `.` or `[` is invalid. Whether the type was written explicitly
   is recorded (LDEV-6041).
3. **Default value.** `=` or `:`, then a full expression.
4. **Doc comment entries** for this argument move from the function's pending
   doc comment to the argument:
   * `@name text` or `@name.hint text` becomes the argument's hint;
   * `@name.key value` becomes argument metadata `key`;
   * consumed entries are removed from the function's annotations.
5. **Argument attributes.** `name` / `name=value` / `name:value`, with no
   comma separator, ending at `,` or `)`. Values are expressions, and the
   colon rules are the same as for function attributes.
   * `hint` and `displayname` set those fields.
   * `default` sets the default only if there wasn't one already.
   * `passby` or `passbyreference` sets pass-by-reference. The values
     `value`, `ref` and `reference` are recognised, as are boolean literals
     (LDEV-3668).
   * Anything else becomes metadata.
6. **`final`** adds the metadata `final` (empty value).

**Trap:** `function f(a=1 b=2)` with no comma parses `b=2` as an *attribute*
of `a`, not as a second argument.

Arguments without a declared type default to `any`. `required` defaults to
false. Pass-by-reference defaults to true.

```cfml
function f(
    required string name hint="the name",
    final numeric count = 1,
    struct opts : {},          // ":" default
    any cb passby="value"
) {}
```

### 4.11 `return`

* `return` must not be followed by a letter, digit or `_`.
* **Bare return.** After `return` and comments, if the next thing is `;`, `}`
  or the end of the script, the return has no value. The `;` is consumed.
  **A line break does not end a bare `return`:** `return⏎ x;` returns `x`.
  This is the opposite of JavaScript (`Script:2204`).
* **Return with a value.** Otherwise a full expression follows, then the
  terminator check with line breaks allowed.
* `return` is allowed anywhere syntactically. At top level it is legal and
  ends the template.

### 4.12 Closures and arrow functions as statements

These are handled by the expression layer:

* `function (…) {…}` as an expression: `function` must be followed by
  optional spaces and then `(`.
* `(args) => body` and `x => body`.

Closure heads reuse the argument rules of §4.10 and the metadata-attribute
rules of §4.9. They don't take the pending doc comment: it is saved and
restored around the closure.

Arrow bodies (`Script:1452-1514`):

* `{` … `}` is a block body. The outer doc comment is preserved (LDEV-5990).
* If the next thing is `;`, `)`, `,`, `}`, `]` or the end of the script, the
  body is **empty** and the function returns null (LDEV-4062).
* Otherwise an optional `return` + whitespace, then one expression, which
  becomes an implicit return.

When a closure or arrow function is the **entire expression statement**, it
stays an expression statement (LDEV-4286). A later compilation step rejects
an unused function value; the parser does not reject it.

### 4.13 Components and interfaces in script

**Component** (`Script:467-504`). Recognition:

1. Optionally one identifier that maps to a component modifier: `abstract` or
   `final`. If the first word isn't a modifier, the parser rewinds to before
   it.
2. Comments, then the literal `component` must be next.
3. The generic multiple-form tag rule runs for the `component` tag. Its
   validity check requires that `component` is followed by whitespace, `;`
   or `{`, and not by `_ =` or `_ (`.

   If that rule doesn't produce a component node (it fell back to an
   expression, LDEV-5399), the parser rewinds and `component` is treated as
   an ordinary identifier. That's how `component = 1` works.
4. A modifier found in step 1 becomes attribute `modifier` (`abstract` or
   `final`).

The component's attributes are parsed with the multiple-form attribute rules
(§5.3). The component tag has `rtexprvalue=false`, so **attribute values are
simple values**:

* string literals: `extends="base"`
* `#expr#` interpolations
* bare words up to whitespace, `;` or `{`: `extends=base.Model`,
  `accessors=true`

A valueless attribute gets the value `true` (`persistent`). Commas between
attributes are optional. The body is one `Statement` in *component* context,
normally a block.

**Interface**: the `interface` script tag, same multiple form, context
*interface*. It has no modifier prefix (`abstract interface` is not
recognised). Inside an interface:

* only function signatures are allowed (checked later);
* the semicolon-less signature rule applies (§4.9).

`extends` / `implements` are ordinary attributes. Comma lists such as
`implements="a,b"` are just strings.

Whenever a component or interface header is parsed, a parser-wide flag is set
that marks the rest of the parse as being inside a component or interface.
That flag changes:

* doc-comment metadata collection for multiple-form tags (§6.3);
* the built-in-name check for functions (§4.9);
* error wrapping (§7).

**Sub-components (multiple components in one file).** A `.cfc` may contain
more than one top-level `component … {}`. The first one is the main
component. Each later one must have a name: either a valueless first
attribute, or `name="…"` with a literal value. Otherwise a post-parse check
fails (`EvComp:142-164`).

```cfml
component { function main() {} }
component Helper { }                 // name from the valueless first attribute
component name="Other" extends="Base" { }
```

**Inline components** (expression level). `new component` followed by
whitespace or `{` re-enters the component rule in the middle of an
expression. The result is an anonymous component expression. If the
component rule declines (for example `new component()`), the parser treats
the code as a normal `new` of something called `component` (LDEV-5533)
(`Expr:1470-1489`).

**Components inside `<cfscript>`.** When not in `ast` mode, a later pass
moves a component found in a root-level `cfscript` to the page root. Any
`import` tags found in that script are moved into the component body
(`EvComp:83-110`). A component anywhere else (inside a function or another
tag) is rejected later. Outside component files, only inline components are
allowed.

### 4.14 `static` members and `static {}` blocks

* `static` followed by optional spaces and `{` is a **static block**. The
  block is parsed as one `Statement` in *static* context, and the result is a
  synthetic `static` tag node. A later pass requires the node to be directly
  in a component body. Inside a `cfscript` that is itself in the component
  body also counts (`Script:1936-1958`).
* `static` as a modifier on functions: §4.9.
* `static.x = 1` and `Cls::member` are expressions (the static scope and the
  `::` operator, `Expr:1652-1687`).
* Member modifiers (`private`, `final`) on assignments are allowed in static
  context (§4.18).

```cfml
component {
    static { static.counter = 0; }
    public static function next() { return ++static.counter; }
}
```

### 4.15 `property`

Only recognised in *component* context, and only as `property` + one
whitespace character (`Script:1807-1927`).

1. The pending doc comment is attached: its hint, plus `@` tags except the
   ones in the property ignore list (§6.3).
2. **Optional dotted type first.** If the first word (declaration scanner,
   leading digit allowed) contains a `.`, it becomes `type`. Otherwise the
   parser rewinds.
3. **Attributes:** name, or name `=` simple value. Values are *not*
   expressions. They are string literals, `#…#`, or bare words. There is
   **no comma separator**, and the list ends **only at `;`**. Because of
   that, a property must be followed by `;` in practice. Without one, the
   attribute loop continues across lines and fails at the next non-identifier
   (see §7). Repeated attributes are allowed, and the last one wins.
4. Terminator check (semicolon or line break).
5. **Positional words.** Valueless words are assigned in order:
   * If no `name=` was given: the first valueless word is provisionally the
     name. If a second valueless word follows and no `type` is known, the
     **first is the type and the second is the name**.
   * If `name=` was given, any valueless word becomes an attribute with an
     empty-string value (for example `required`).
6. If there's still no type, `type="any"` is added and flagged as a default.
7. No name is a hard error.

```cfml
property name="firstName" type="string" default="";
property string lastName;            // type string, name lastName
property com.acme.Address address;   // dotted type
property age;                        // type any
property name="id" fieldtype="id" generator="increment";
```

### 4.16 `param`

`param` + one whitespace character, then comments (LDEV-3619). If anything
fails, the parser rewinds and re-parses the code as an expression statement,
so `param = 5;` still assigns a variable. See `Script:1960-2129`.

**Head shortcuts.** Only if the first word isn't one of the `param` tag's own
attribute names (`name`, `type`, `default`, `min`, `max`, `pattern`, …):

* `param x = expr;`: name `x`, default `expr`.
* `param T x [= expr];`: type `T`, name `x`, optional default. The second
  word must not be an attribute name either.
* `param x …`: name `x`. The parser continues with attributes after `x`.

Words are read with the declaration scanner (leading digit allowed), so
`param request.a.b = 1;` and `param url["k"] = "";` work.

**Then attributes.** `name=value` pairs with optional commas. The list ends
at `;`, values are **full expressions**, and valueless words are positional.
Then the terminator check (semicolon, empty `{}` or line break).

**Post-processing:**

* Explicit `name=` and `type=` are taken as given.
* A single *unknown* attribute `foo=bar` is interpreted as name `foo`,
  default `bar`, because param's attribute type is "mixed".

  Two such attributes, or one combined with an explicit `name=`, are a hard
  "attribute not allowed" error (LDEV-4366).
* Valueless words:
  * if neither name nor type is known yet, two valueless words are type then
    name;
  * a single valueless word fills the name, or the type if the name is
    already known;
  * any further valueless words become empty-string attributes.
* No name is a hard error.

```cfml
param name="url.page" default=1 type="numeric";
param url.page = 1;
param numeric url.page = 1;
param string form.email;
```

### 4.17 `import`

`import` is the single-form `import` script tag: single attribute `path`,
required, `rtexprvalue=false`. The path is therefore a **simple value**: a
string literal or the bare text up to whitespace, `;` or `{`. So all of
these work:

* `import com.acme.*;`
* `import "com.acme.User";`
* `import java:java.util.ArrayList;` (the colon is allowed in bare text)

Named forms (`import taglib="…" prefix="x";`) switch to the multiple form
(§5.2). The import tag's evaluator runs **during parsing**, and `taglib` /
`prefix` imports register tag namespaces. Those namespaces are *not* usable
from script: the `cfX()` form accepts only the core namespace (§5.4).

In a script component file, `import` statements may come before
`component`.

### 4.18 Expression statements and member modifiers

This is the last alternative (`Script:2539-2606`).

* **Member modifiers.** In *component* or *static* context only, the
  statement may start with:
  * `final` + whitespace
  * then `private` | `package` | `public` + whitespace
  * then `final` + whitespace (if it didn't come first)

  `remote` + whitespace is a hard error (access not supported here). When
  modifiers are present, the expression **must be an assignment**. Otherwise
  it's a hard error: the parser assumes a function name was left out.
* The expression is parsed with the current body as parent. Then the
  terminator check runs (semicolon or line break).
* The bare-variable → empty-assignment rule of §4.3 applies.
* If the expression is a named function expression, it's promoted to a
  function statement. Closures and arrow functions stay expressions.

```cfml
component {
    private x = 1;
    public final VERSION = "1.0";
}
```

### 4.19 `break`, `continue`, `rethrow`, `retry`, `abort`, `exit`, `throw`, `include`, `location`, `setting`, …

These are all script tags. See §5, and the table in §5.5 for each one's
single attribute. A few worth spelling out:

* `break;` and `break outerLabel;`, `continue;` and `continue lbl;`. The label
  is the optional single attribute `label`. It must be **on the same line**
  as the keyword. If it isn't, the keyword is bare and the next line is a new
  statement.
* `abort;`, `abort "message";` (single attribute `showError`, optional), and
  `abort type="page";` (named, LDEV-2133).
* `exit;`, `exit "exitTag";`, `exit method="exitTag";`.
* `throw "msg";` and `throw message="m" type="t" detail="d";`.
  `throw (message="m")` with a space before `(` is the tag with named
  attributes in parentheses.

  `throw("msg")` with **no space** is *not* the tag: the name must be
  followed by whitespace, `;`, `}` or `{`. It is a call to the `throw`
  built-in function. `throw { message: "m" };` passes a struct literal as the
  single value, because `message` has type `any`.
* `rethrow;`, `retry;`, `logout;`.
* `include "file.cfm";`, `include template="x";`, and
  `include "x.cfm" runonce=true cachedwithin=…;` (extra named attributes on
  the same line, LDEV-3069).
* `location url="x" addtoken=false;` is multiple form, so there is no bare
  single value. `location("x")` is the built-in function.
* `setting requesttimeout=60 enablecfoutputonly=false;`
* `sleep 1000;` (required single attribute `time`). `sleep(1000)` is the
  built-in function.
* `pageencoding "utf-8";` triggers a re-parse with that charset.
* `silent { … }` (LDEV-5310: also `silent{`).

### 4.20 Tag islands

```` ``` ```` at a statement start switches to **tag mode** (CFML markup with
`#…#` output) until the next ```` ``` ````. A literal ```` ``` ```` inside the
island is written as ```` `````` ```` (six backticks). The island is one
statement node. A missing closing fence is a hard error (`Script:2215-2236`,
`Tag:591-700`).

```cfml
<cfscript>
x = 5;
```
<cfoutput><b>#x#</b></cfoutput>
```
y = x * 2;
</cfscript>
```

### 4.21 Java functions (`type="java"`)

A function whose metadata attributes include `type="java"` (a string literal)
has a body written in **Java**. The body is *not* parsed as CFML
(`Script:1146-1266`, `Script:1340-1449`).

* After the attributes, and after skipping CFML comments, `{` is required.
* **Finding the end:** a raw brace-depth scan that ignores braces inside
  `"…"` and `'…'`. A quote counts as escaped when the character before it is
  a backslash. The scan stops at the brace that matches the opening one.
  Java comments are *not* recognised, so a brace or quote inside a Java
  comment breaks the scan. Reaching the end of the file is a hard error
  (reported at the opening line plus an offset).
* The raw Java text between the braces is stored on the function. Compiling
  it is not a parser concern. The following attributes are lifted out of the
  attribute list: `returntype`, `output`, `bufferoutput`, `modifier`,
  `access`, `displayname`, `hint`, `description`, `returnformat`,
  `securejson`, `verifyclient`, `localmode`.
* **Type rules (semantic).** A return type is mandatory. Argument and return
  types must be literals. Recognised Java types:
  * Java primitive names and their boxed names
  * CFML type names: `any`, `array`, `binary`, `base64`, `component`, `date`,
    `datetime`, `numeric`, `number`, `node`, `object`, `query`, `string`,
    `struct`, `timespan`, `xml`
  * anything else is treated as a class name

  (`FDF:149-258`)

```cfml
numeric function fastAdd(numeric a, numeric b) type="java" {
    return a + b;   // Java source
}
```

Statement-level `new java:…` doesn't exist. `new java:Foo()` and
`createObject("java", …)` are expressions.

---

## 5. Tags in script

Any tag in the core tag library that has a `<script>` descriptor with type
`single` or `multiple` can be written in script (`TLD`, `TLTS:27-29`,
`TagLib.getScriptTags`). There are two surface forms.

### 5.1 How a tag name is recognised

The **generic form** (`lock name="x" {}`) and the **call form**
(`cflock(name="x") {}`) are tried one after the other. They are tried only
after every statement keyword rule (§3.2) has failed, and after `component`.

* The generic form loops over all script-enabled core tags. The loop order
  isn't specified: Lucee keeps them in a hash map. Because each tag requires a
  delimiter after its full name, the order only matters for the appendix tag
  `_` (below).
* Tag names compare case-insensitively against the lower-cased tag name.

### 5.2 Generic form: single-attribute tags (`type=single`)

Rule (`Script:2238-2389`):

1. The tag name must be followed by one of these, or the rule declines:
   * whitespace, `;` or `}`, or the end of the script;
   * `{`, only if the tag has a body.
2. Comments are skipped.
3. **Named-attribute escape.** If the next thing is `ident` + spaces + `=`
   (but not `==`), and `ident` is one of this tag's attributes *other than*
   its single attribute, the whole statement is re-parsed as the **multiple
   form**: `abort type="page";` (LDEV-2133).
4. **The single value.** The single attribute is the first attribute in the
   tag definition whose script support is `optional` or `required`. It is
   read when:
   * it is *required*; or
   * it is *optional* and the statement isn't over. "Over" means `;`, `}`,
     the end of the script, or **a different line** than the keyword. So an
     optional value must start on the same line as the keyword.

   The value is read as follows:
   * `{` → parsed as a struct literal, if the attribute's type isn't simple
     (`string`, `boolean`, `number`, `numeric`). If that fails, the parser
     rewinds.
   * `ident = "…"` or `ident = '…'`, optionally in parentheses, where `ident`
     is a known attribute of this tag → the multiple form is used for the
     rest, including the parentheses. This is a quoted-literal check:
     `include template=someVar` is *not* caught here.
   * Otherwise → the value is a full expression (if `rtexprvalue=true`) or a
     simple value.
   * If the value starts with `=`, `+` or `-`, the statement isn't this tag.
     The rule declines so that `abort = 1` or `abort++` stay expressions.
5. If a value was read, it's stored under the single attribute's name and
   cast to its declared type.

   **Extra named attributes on the same line** (LDEV-3069): if more of this
   tag's named attributes follow on the *same line*, they're parsed with the
   multiple-form attribute rules.
6. If the attribute is *required* and no value was read (and there was no
   named-attribute path), the rule declines.
7. The body or the terminator follows (§5.4).
8. **Fallbacks on error:** if anything throws, the parser rewinds and tries an
   **expression statement**. Probed on Lucee 7.1.2.195: `throw ( type=( t ),
   message="m" );` is a call of the `throw()` function with two named
   arguments, because the single value `( type=( t )` stops at the `,`. If that also fails, it tries the **multiple
   form**. If that fails too, it reports the *first* error.

### 5.3 Generic form: multiple-attribute tags (`type=multiple`)

Rule (`Script:1531-1640`):

1. The full tag name must be next. For tags with an *appendix* (only the
   custom-tag tag `_`), an identifier must follow directly. For example,
   `_mytag` is custom tag `cf_mytag`.
2. **Validity:** the next character must be whitespace or `;`, or `{` if the
   tag has a body. It must **not** be whitespace followed by `=` or `(`. So
   these are all expressions:
   * `lock = 1` and `http ("x")`;
   * `thread.x` (a `.` follows);
   * `lock++` (no delimiter).
3. If this is the component or interface tag, the parser-wide
   component/interface flag is set (§4.13).
4. If that flag is set (from this or an enclosing component), the pending
   doc comment is attached as metadata (§6.3).
5. **Attributes** (`Script:2774-2954`):
   * A list of `name` or `name = value`, ending at `;` or `{`, with an
     **optional `,` after each attribute**.
   * Values are full expressions when the tag's script descriptor has
     `rtexprvalue=true`. Otherwise they are simple values (§3.5).
   * Attribute names use the tag identifier rules (letters, digits, `_`, `-`,
     `:`). `:` is *not* a name/value separator in this form.
   * A valueless attribute gets boolean `true`.
   * The same name twice is a hard error.
   * Name checks against the tag definition:
     * *fixed* attribute type: an unknown name is a hard error that lists the
       valid names;
     * *mixed*: unknown names are kept as dynamic attributes;
     * *dynamic*: every name is accepted;
     * `attributeCollection` is always accepted and typed as a struct.
   * **Required attributes:** a missing required attribute without a default
     is a hard error. If `attributeCollection` is present, it's recorded as
     missing instead.
   * **Defaults:** attributes with a default in the tag definition are added
     with a "default" flag.
6. The body or the terminator follows (§5.4).
7. **Fallbacks on error.** If the error happened **before any attribute name
   was read**, the parser rewinds and tries an expression statement. A tag
   with no attribute and no body is a tag only when `;` (or `{}`) follows:
   otherwise it is read again as an expression. Probed on Lucee 7.1.2.195:
   `lock` alone on its line (before `}`) is the variable `lock`, and `query`
   followed by `.newQuery()` on the next line is the call `query.newQuery()`. Once an
   attribute name has been read, the error is final. For component and
   interface tags the error is wrapped as a component error (§7).

```cfml
lock name="cache" type="exclusive" timeout=10 {
    application.x++;
}
http url=endpoint method="post" result="res" {
    httpparam type="header" name="Accept" value="application/json";
    httpparam type="body" value=serializeJSON(data);
}
savecontent variable="html" { include "view.cfm"; }
thread name="t1" action="run" { sleep(10); }
thread action="join" name="t1";
loop from=1 to=10 index="i" { … }
transaction { … }
query name="q" datasource="ds" { echo("SELECT 1"); }
```

### 5.4 Call form (`cfTag(…)`) and tag bodies

**Call form** (`Script:1642-1764`):

1. The namespace prefix of a **core** tag library (`cf`) must be next. Other
   tag libraries, such as imported ones, are rejected here.
2. A tag identifier follows (colons allowed), lower-cased.
3. The tag is looked up by that name. If there's no exact match, the parser
   looks for an appendix tag whose name is a prefix of the identifier (for
   example `cf_foo` → tag `_` with appendix `foo`). If nothing matches, the
   rule declines, so `cfwhatever = 1` is a normal assignment.
4. The tag must have a script descriptor. If it doesn't, the rule declines.
   So `cfoutput(...)` and `cfif(...)` are not tags in script.
5. After comments, either:
   * `(`: attributes follow. The list ends at `)` and the closing `)` is then
     consumed if present. Commas are optional separators. `=` **and `:`** are
     both name/value separators. Values are **always full expressions**,
     whatever the tag's `rtexprvalue` says.
   * No `(`: the tag has no attributes. This is accepted only if `;`, `}` or
     the end of the script follows. A line break is not enough: `cfabort;` is
     fine, but `cfabort` on its own line is not.

   If neither applies, the rule declines.
6. Context, component/interface flag and doc-comment metadata work as in the
   multiple form.
7. The body or the terminator follows.

```cfml
cfhttp(url="https://x", method="get", result="r") {
    cfhttpparam(type="header", name="X", value="1");
}
cflock(name="n", timeout:5) { … }
cfabort;
cf_mytag(attr=1);
```

**Bodies and terminators** (the same for all three rules, `Script:1626-1637`,
`Script:2373-2380`):

* **Tag with a body** (body content `free` or `must`): the **next single
  `Statement`** is parsed as the body, in the tag's script context. It's
  normally a block.
  * For a `free` body, a `;` means "no body" (`thread action="join" …;`).
  * For a `must` body, a `;` still attaches an *empty* body.
  * A statement that's neither a block nor `;` becomes the one-statement
    body. This is rarely possible, because attribute parsing eats words.
* **Tag without a body** (`empty`): the terminator check with empty braces
  and line breaks allowed. `abort {}` is tolerated.

### 5.5 Core tags with a script form

Extracted from `core-base.tld` at this commit. Columns:

* **Form:** `single` or `multiple`.
* **Expr:** `rtexprvalue`. If `N`, generic-form attribute values are simple
  values. The call form always uses expressions.
* **Body:** `empty` (none), `free` (optional) or `must` (required).
* **Ctx:** the script context of the body (blank means "other").
* **Attr type:** how unknown attribute names are treated.
* **Single attr:** for single-form tags, attribute : script support : type.

| Tag | Form | Expr | Body | Ctx | Attr type | Single attr / notes |
|---|---|---|---|---|---|---|
| abort | single | Y | empty | | fixed | showError : optional : string |
| admin | multiple | Y | empty | | dynamic | hidden |
| associate | multiple | Y | empty | | fixed | |
| break | single | Y | empty | | noname | label : optional : string |
| retry | single | Y | empty | | fixed | — (no attribute) |
| cache | multiple | Y | free | | fixed | |
| component | multiple | **N** | must | component | mixed | see §4.13 |
| continue | single | (unset → N) | empty | | noname | label : optional : string |
| content | multiple | Y | free | | fixed | |
| cookie | multiple | Y | empty | | fixed | |
| dbinfo | multiple | Y | empty | | fixed | |
| directory | multiple | Y | empty | | fixed | |
| execute | multiple | Y | free | | fixed | |
| exit | single | Y | empty | | fixed | method : optional : string |
| feed | multiple | Y | empty | | fixed | |
| file | multiple | Y | free | | fixed | |
| flush | multiple | Y | empty | | fixed | (has script-support attributes but is multiple form) |
| forward | single | Y | empty | | fixed | template : required : string |
| header | multiple | Y | free | | fixed | |
| htmlbody | multiple | Y | free | | fixed | |
| htmlhead | multiple | Y | free | | fixed | |
| http | multiple | Y | free | | fixed | |
| httpparam | multiple | Y | empty | | fixed | |
| import | single | **N** | empty | | fixed | path : required : string |
| interface | multiple | **N** | must | interface | mixed | |
| include | single | Y | empty | | fixed | template : required : string (runOnce is also script-capable, but the first one wins) |
| insert | multiple | Y | empty | | fixed | |
| invoke | multiple | Y | free | | mixed | |
| invokeargument | multiple | Y | empty | | fixed | |
| ldap | multiple | Y | empty | | fixed | |
| location | multiple | Y | free | | fixed | |
| lock | multiple | Y | must | lock | fixed | |
| log | multiple | Y | empty | | fixed | |
| loop | multiple | Y | must | loop | fixed | (the condition form is rejected in script) |
| module | multiple | Y | free | | dynamic | |
| objectcache | multiple | Y | empty | | fixed | |
| param | multiple | Y | free | | mixed | also has the dedicated rule §4.16, tried first |
| processingdirective | multiple | Y | free | | fixed | re-parse trigger |
| pageencoding | single | Y | free | | fixed | charset : required : string |
| procparam | multiple | Y | empty | | fixed | |
| procresult | multiple | Y | empty | | fixed | |
| query | multiple | Y | free | query | fixed | |
| queryparam | multiple | Y | empty | | fixed | |
| luceeai | multiple | Y | must | | fixed | hidden |
| luceeaiinquiry | multiple | Y | empty | | fixed | hidden |
| rethrow | single | Y | empty | | fixed | — |
| savecontent | multiple | Y | must | savecontent | fixed | |
| schedule | multiple | Y | empty | | fixed | |
| setting | multiple | Y | free | | fixed | |
| sleep | single | Y | empty | | fixed | time : required : number |
| stopwatch | multiple | Y | must | | fixed | |
| storedproc | multiple | Y | free | | fixed | |
| thread | multiple | Y | free | | mixed | (the context keyword `thread` exists but isn't set in the tag library) |
| timeout | multiple | Y | free | | fixed | |
| throw | single | Y | empty | | fixed | message : optional : any |
| timer | multiple | Y | must | | fixed | |
| transaction | multiple | Y | must | | fixed | |
| trace | multiple | Y | free | | fixed | |
| update | multiple | Y | empty | | fixed | |
| wddx | multiple | Y | empty | | fixed | |
| xml | multiple | Y | must | | fixed | |
| `_` (custom tag) | multiple | Y | free | | dynamic | appendix tag, hidden: `_name …` / `cf_name(…)` |
| application | multiple | Y | empty | | mixed | |
| error | multiple | Y | empty | | fixed | |
| login | multiple | Y | must | | fixed | |
| loginuser | multiple | Y | empty | | fixed | |
| logout | single | Y | empty | | fixed | — |
| silent | single | Y | must | | fixed | bufferOutput : optional : boolean |
| collection | multiple | Y | empty | | fixed | |
| index | multiple | Y | empty | | fixed | |
| search | multiple | Y | empty | | fixed | |

**Core tags without a script form.** These can't be used as tags in script
in either form:

`authenticate`, `case`, `catch`, `defaultcase`, `else`, `elseif`, `finally`,
`if`, `property`, `luceeconfiguration`, `return`, `set`, `static`, `switch`,
`try`, `x_`, `while`, `formclassic`, `inputclassic`, `selectclassic`,
`ajaximport`, `ajaxproxy`, `argument`, `col`, `div`, `function`,
`ntauthenticate`, `object`, `registry`, `output`, `script`, `servlet`,
`servletparam`, `table`.

Many of these have native script syntax instead (`if`, `try`, `switch`,
`function`, `return`, `property`, `static`).

**Extensions** (mail, zip, image, pdf, chart, …) ship their own tag
libraries with the same `<script>` descriptor. A new parser should load the
script form and attributes from tag metadata rather than hard-coding the
table above.

**Label attribute (noname attribute type).** `break` and `continue` use the
*noname* attribute type. That doesn't matter for the single value, which is
only ever the label.

---

## 6. Doc comments and annotations

### 6.1 Capture

When a `/** … */` comment is skipped **outside a function body**, it replaces
the parser-wide *pending doc comment* (`Expr:2252-2255`). Inside function
bodies, doc comments are ordinary comments. This includes closures and arrow
function block bodies.

`Statement` clears the pending doc comment when it finishes. So a doc comment
applies only to the statement that starts directly after it:

* The comment is picked up by the comment skipping at the start of that
  statement, or at the end of the previous one.
* Only the **last** doc comment before a declaration counts.
* A normal comment between the doc comment and the declaration doesn't
  detach it.
* Any statement in between does.

### 6.2 Parsing the doc comment text

From `DocCT:32-107`:

1. The raw text is kept, for round-tripping.
2. The text is trimmed, then the leading `/**` and trailing `*/` are removed.
3. The text is processed line by line:
   * leading whitespace and any run of `*` characters are skipped;
   * a line that starts with `@` is a **tag line**;
   * any other line is **hint text**, and a newline is added after it.
4. **Tag line:** the tag name is everything up to the next whitespace. If
   the name is empty (a lone `@`), the tag is named `@` with value true.
   * If only whitespace follows before the end of the line, the value is
     boolean `true`.
   * Otherwise the value is the rest of the line. It is unwrapped: trimmed,
     and surrounding quotes removed (see open questions).
   * Tag values are **single-line**. Following non-`@` lines become *hint*
     text.
5. Tags are kept in a map by name, so a **duplicate `@name` overwrites** the
   earlier one. The map has no reliable order.
6. **Hint:** if there's an `@hint` tag, its trimmed value is the hint and the
   tag is removed from the map. Otherwise the collected hint text, unwrapped,
   is the hint.
7. If anything throws while parsing, the doc comment is silently dropped.

```cfml
/**
 * Fetches a user.
 * More description here.
 * @id.hint  the user id
 * @id.type  numeric
 * @returns  struct
 * @deprecated
 */
public struct function getUser(required id) {}
```

Result:

* hint: "Fetches a user.\nMore description here."
* argument `id`: hint "the user id", metadata `type=numeric`
* function annotations: `returns="struct"`, `deprecated=true`

### 6.3 Where doc comments attach

| Target | What is attached | Filtering |
|---|---|---|
| Named function (§4.9) | The hint becomes the function hint and description. All remaining `@` tags become annotations / metadata. The raw text is stored. | Argument entries (`@arg`, `@arg.hint`, `@arg.x`) are moved to the arguments first (§4.10). |
| Argument | `@arg` or `@arg.hint` → hint. `@arg.key` → metadata. | Removed from the function's map. |
| Component / interface | The hint becomes the `hint` metadata. `@` tags become annotations and component metadata. | These component tags are ignored: `output`, `synchronized`, `extends`, `implements`, `displayname`, `style`, `persistent`, `accessors`. Interfaces ignore the same list without `synchronized` and `implements`. (`Script:120-121`) |
| Property | The hint and `@` tags become property metadata. | These are ignored: `default`, `fieldtype`, `name`, `type`, `persistent`, `remotingFetch`, `column`, `generator`, `length`, `ormtype`, `params`, `unSavedValue`, `dbdefault`, `formula`, `generated`, `insert`, `optimisticlock`, `update`, `notnull`, `precision`, `scale`, `unique`, `uniquekey`, `source` (`Script:122-124`). So ORM mapping can't be set through doc tags. |
| Multiple-form or call-form tags inside a component | The same as for a component (the component ignore list) | A side effect of the parser-wide component flag (`Script:1606-1611`, `Script:1733-1738`). Only reachable outside function bodies. |
| Closures, arrow functions, everything else | Nothing | The pending comment is saved and restored around inline functions (LDEV-5990). |

Attaching a doc comment to a component, interface, property or tag
*consumes* it (clears it). For functions, the function takes it when it
attaches the comment.

### 6.4 Inline annotations vs doc annotations

Metadata can also be written **inline**:

* function attributes after `)`;
* argument attributes after the name or default;
* component attributes before `{`;
* property attributes.

Inline and doc-comment metadata end up in the same metadata struct. The AST
keeps doc-comment entries separately as *annotations* for round-tripping. An
implementation that targets tooling should keep both, with their source
positions.

---

## 7. Errors and positions

### 7.1 General model

* **There is no error recovery.** The first hard error aborts parsing of the
  whole template, and that one error is reported. Its position is the
  cursor's line and column *at the moment the error was detected*, which is
  usually just after the last token consumed. For `.cfs` files and wrapped
  `.cfc` files, positions are corrected by the wrapper offset.
* "Soft failure" (the rule declines and the parser rewinds) is how
  alternatives are chosen. A new parser that wants error recovery for an IDE
  must keep the *soft* decisions the same. It may add recovery only at
  points where Lucee raises a *hard* error.

### 7.2 Soft failures and fallbacks

Each entry names the rule, when it declines, and what happens next.

* **Function declaration**
  * Declines when there's no word, the name contains `,` or `[`, or there's
    no `function` word.
  * Next: the later alternatives are tried.
* **while / do / for**
  * Declines when neither the keyword nor a `label:` + keyword is found.
  * Next: the later alternatives.
* **Component declaration**
  * Declines when `component` isn't next, or the tag rule didn't yield a
    component.
  * Next: rewind; the later alternatives.
* **property / param**
  * Declines on any error inside the rule.
  * Next: an expression statement from the start. If that fails too, the
    property/param error is reported.
* **Single-form tag**
  * Declines when the delimiter after the name is missing, a required value
    is missing, or the value starts with `=`, `+` or `-`.
  * Next: the next tag, then the later alternatives.
* **Single-form tag, error inside**
  * Happens when anything throws.
  * Next: an expression statement. If that fails, the multiple form. If that
    fails, the first error is reported.
* **Multiple-form tag**
  * Declines when the delimiter check fails.
  * Next: the next tag, then the later alternatives.
* **Multiple-form tag, error before the first attribute name**
  * Happens when anything throws before an attribute name has been read.
  * Next: an expression statement. If that fails, the error is reported.
* **`cfX` call form**
  * Declines when the tag is unknown, has no script form, or has neither `(`
    nor a terminator.
  * Next: the later alternatives.
* **else-if**
  * Declines when `else` isn't followed by `if (`.
  * Next: rewind; try a plain `else`.
* **Lambda head (expression layer)**
  * Declines when the argument list is invalid or `=>` is missing.
  * Next: rewind; other expressions.
* **Inline component**
  * Declines when `new component` is followed by something other than
    whitespace or `{`, or the component rule declined.
  * Next: an ordinary `new`.

### 7.3 Hard errors (paraphrased, not verbatim)

**Control flow**

* `if`, `else if`, `while`, `switch` or `do … while`: missing `)`.
* `switch`: missing `{`. A clause other than case/default, or a second
  `default`, inside the braces.
* `case`: no `:` after the value.
* `do`: no `while` after the body.
* `for`: malformed header (no `;` or `in`, missing the second `;`, missing
  `)`). Left side of `for … in` is not a variable.
* `try`: no catch and no finally.
* `catch`: neither a type word nor a string literal; missing `)`.

**Functions**

* Function prefix: misplaced `function`, too many return-type words, or
  conflicting modifiers.
* Outside components: the function name is a built-in function name.
* Missing `(` or `)` after a committed function name.
* An invalid argument definition.
* A non-literal `type` attribute.
* A static function in an interface.
* Java body: missing `{`, or the end of the file reached while scanning.

**Comments and blocks**

* An unclosed `/*` or `<!---`.
* A missing `}` at the end of a block.

**Terminators**

* A missing `;` or line break after an expression statement, `return`,
  `property` or a body-less tag.

**Tags and attributes**

* The same attribute twice.
* An attribute that's not allowed (fixed attribute type). The valid names
  are listed in the detail.
* A required attribute is missing.
* A tag attribute name that is not a tag identifier. For example, when the
  attribute loop meets `}` or `(`.
* A missing `)` after parenthesised single-tag attributes.

**Declarations**

* A property or param with no name.
* A dynamic param attribute combined with others.
* `remote` on an expression statement.
* An access or final modifier on something other than an assignment.

**Tag islands**

* Missing closing ```` ``` ````.

### 7.4 Component error wrapping

Errors raised while parsing a component or interface tag are wrapped in a
special "component error". That also covers errors raised when the multiple
form or the call form runs with component context (`Script:1547-1552`).

The `.cfc` loader uses this wrapper to decide whether to retry the file in
another mode, and to report the script-mode error rather than the tag-mode
one (`Tag:222-300`). A new parser should mark errors that happen inside a
component declaration so the file-level driver can choose which error to
show.

### 7.5 Post-parse validation (not the parser's job, but visible to users)

These checks run in tag evaluators after a node is built. They report errors
with the node's position. A language server may report them as diagnostics
rather than syntax errors:

* `break` or `continue` outside a loop, or with an unknown label.
* `rethrow` outside a catch.
* A `loop` condition form used in script.
* A static block outside a component body.
* `property` outside a component.
* A component nested in other tags, or outside a `.cfc` file (unless it is
  inline).
* A sub-component without a name.
* `initMethod` on a component (not supported).
* An interface body containing anything but public function declarations.
* A non-literal `extends`, `implements`, `output` or `modifier`.
* Function `modifier`, `localmode`, `output` or `bufferoutput` values that
  aren't literals.

---

## 8. Open questions

Probes below were run with `pnpm run lucee:probe "<code>" --mode tag|script` (Lucee 7.1.2.195, `astFromString`), on 2027-01-01.

1. **Access and modifier word lists.** **Answered.** In a component, `package`, `remote`, `private` and `public`
   set `access` (`PACKAGE`, `REMOTE`, `PRIVATE`, `PUBLIC`) and `accessExplicit:true`. `final` and `abstract` set
   `modifier` (`"modifier":"FINAL"`). Words are case-insensitive (`PRIVATE FUNCTION a(){}` is `PRIVATE`).
   `static` is **not** a modifier: `component { static function f(){} }` gives a `BlockStatement` with
   `static:true` that wraps the `FunctionDeclaration`. `static public function g(){}` and
   `public static function h(){}` are both accepted. `abstract function f();` in `component{}` is accepted.
2. **Unwrapping doc tag values.** **Answered.** For `@a "q x"`, `@b 'sq'`, `@c  spaced  ` and `@d "  inner  "` the
   `annotations` are `a: "q x"`, `b: "sq"`, `c: "spaced"`, `d: "  inner  "`: both quote kinds are removed, an
   unquoted value is trimmed, and whitespace inside the quotes is kept. The free text is `annotations.description`
   (`"doc"`), and `docblock` holds the whole comment text.
3. **Property without a semicolon before `}`.** **Answered: error.** `component { property name="x" }` fails with
   "Invalid Identifier, the following character cannot be part of an identifier [}]". With `;` it parses to a
   `CFMLTag` `property` with the attribute `name`. Lucee runs neither, so the parser may report the error or
   recover quietly, but must not crash.
4. **Comma expressions in a `for` header.** **Answered: error.** `for (i=0, j=0; i<1; i++) {}` fails with
   "invalid syntax in for statement" and so does `for (i=0; i<1; i++, j++) {}`.
5. **Dotted labels and dotted function names.** **Answered: accepted.** `a.b: while (true) {}` gives a
   `WhileStatement` with `label:"a.b"`. `function a.b() {}` gives a `FunctionDeclaration` whose `name` is
   `StringLiteral "a.b"`.
6. **Hash-map order of script tags.** **Open:** not observable through `astFromString`.
7. **`else` directly followed by a non-space character.** **Answered: copy it.** `if (a) x=1; else;` gives an
   `IfStatement` with `alternate:null` followed by a separate statement: `AssignmentExpression` of
   `Identifier ELSE` with `right: EmptyLiteral`. That is how Lucee models any bare identifier statement
   (`foo;` gives `AssignmentExpression FOO = EmptyLiteral`; `bar.baz;` the same with a member chain). `else"x";` is
   an error ("Missing [;] or [line feed] after expression"). `elseif (b) {}` (one word) is accepted as an
   `else if`. The branch of `if (a) x=1;` is wrapped in a `BlockStatement`.
8. **`case` boundary asymmetry.** **Answered: confirmed.** `switch (x) { case"a": y=1; break; case 2: … }` parses
   (clause start accepts `case"a":`), but `switch (x) { case 1: y=1; case"a": break; }` fails with "Missing [;] or
   [line feed]" (the end of the previous body only recognises `case` followed by whitespace). The parser should use
   the looser rule in both places, because the tighter failure is never something Lucee runs.
9. **`continue` has no `rtexprvalue`.** **Answered.** `a: while (true) { continue a; break a; }` gives
   `continue` with the attribute `label` = `StringLiteral "a"` and `break` with `label` =
   `CastExpression string(Identifier A)`. Both labels are plain identifiers in practice.
10. **Doc comment on a tag in a component body.** **Answered.** `component { /** x */ lock name="a" timeout=1 { } }`
    gives the `lock` `CFMLTag` the keys `docblock:"/** x */"` and `annotations:{"description":"x"}`.
11. **The `thread` context.** **Open:** no observable effect through `astFromString`.
12. **Versions.** **Pinned:** every answer here is for Lucee 7.1.2.195. The parser accepts the newest syntax for
    every file. `x = () => ;` (an empty arrow body) gives a `LambdaDeclaration` with an empty body block (LDEV-4062).

Other behaviour found while probing:

* A function with no `{` body, `x = function() x=1;`, is not an error and not a one-statement body: `x=1` is read as
  an **attribute** (`metadata:{"x":"1"}`) and the body is empty. `x = function() return 1;` is an error.
* An unknown word followed by attributes is a syntax error in script (`unknownthing a=1;` fails), an unknown word
  alone is a bare identifier statement (`unknownthing;` is `AssignmentExpression UNKNOWNTHING = EmptyLiteral`), and a
  custom tag written as a call is accepted: `cf_foo(a=1);` is a `CFMLTag` with `name:"_"`, `appendix:"foo"`,
  `fullname:"cf_foo"`.
* `<cfcomponent>…</cfcomponent>` inside a script-mode source is a syntax error.
* `retry` outside `catch` fails with "Wrong Context, tag [cfretry] must be inside a [cfcatch] tag", and `rethrow`
  outside `catch` fails in the same way. Both are fine inside `catch`. Lucee checks this at parse time, but the
  parser never reports it (it is not a syntax error).
