# Where the parser differs from Lucee

The parser follows the behaviour documents in [lucee-behaviour](lucee-behaviour/README.md). This file lists
where it does something else on purpose, and why. Lucee stops at the first error; the parser never does, so
everything about recovery is ours and isn't listed here unless it changes how valid code is read.

The conformance test (`src/parser/test/conformance.test.ts`, CONTRIBUTING.md "Conformance fixtures") compares
the tree with Lucee's `astFromString()` on the fixtures in `resources/test/parser/conformance/`. Differences in
shape only are mapped by its adapter (`src/parser/test/luceeShape.ts`) and listed under "Tree shapes" below. The
differences it keeps on purpose are in `known-differences.json`, and each of them is marked *(conformance:
`fixture`)* here.

Two rules hold for every part of the parser:

- **One error per recovery, and at most one shown per line.** Inside the parser each recovery reports one error
  (`ParserContext`: after an error, further ones are dropped until a significant token is read), and every error a
  recovery reports is kept, so no parse decision depends on what else is on the line. `parse()` then sorts the
  errors by position (start, end, code) and shows only the first that starts on each line (`firstErrorPerLine`):
  the second error on a line is almost always a consequence of the first. Position alone decides, whatever order
  the errors were reported in, so an `unclosed` at a construct's start wins its line only when it comes first
  there; an incremental reparse gets the same result from the merged list. A `tooDeep` (at most one a parse) is
  always shown and doesn't take its line. On a minified one-line file only the first error shows.
- **At most 3 errors per edit is sampled, not guaranteed.** The recovery test checks a seeded sample of single-
  character deletions of the fixture files. An exhaustive scan of every such deletion exceeds 3 errors, or loses a
  declaration the deletion didn't touch, in about 0.33 % of cases (66 of 20,281, 2027-01-01).
- **A parser that throws** (a bug) gives a fallback result: one `ErrorNode` and one `error` token over the whole
  text, one error, `degraded` and `crashed` set. The tests fail whenever it is taken.

## Templates and tags

- **Unknown tags are never errors.** An unknown `cf` tag (`<cfxyz>`) is a generic tag with a free body, as in
  Lucee's AST mode; a real Lucee compile rejects it. It may be a custom or extension tag the parser doesn't know.
- **An empty `cfimport` prefix doesn't capture `cf` tags.** After `<cfimport prefix="" taglib="…">` Lucee tries the
  page library first, so every tag, `<cfoutput>` included, becomes a custom tag. The parser makes every name that
  doesn't start with `cf` a custom tag and keeps `cf` names as core tags.
- **`cfimport` doesn't check its taglib.** A prefix counts from the `cfimport` on whenever `prefix` is a constant
  and `taglib` is present. Lucee also checks that the taglib exists and that both values are constants.
- **No restarts.** `cfprocessingdirective` and `cfpageencoding` are ordinary free-body tags. Lucee restarts the
  parse when they change a setting; none of those settings changes the tree.
- **Attributes Lucee reads raw are parsed like any other.** `cfloop condition` and `cflocation abort` keep `#`
  as text in Lucee (rtexprvalue false); the parser reads `#…#` in them as interpolations. Lucee's AST mode parses
  them as expressions too, so the conformance goldens agree (`tag-raw-attributes.cfm`).
- **`#…#` in a body of `cffunction` or `cfcomponent`** is live when `output` is the constant `true` or `yes`
  (checked with Lucee 7.1.2.195: `output="yes"` turns hashes on). Other values that cast to true (`1`) leave it off.
- **Stray end tags.** An end tag whose name no open tag has is a `strayEndTag` error and stays text; the open tags
  stay open. Lucee closes a free-body tag it is in implicitly, then fails. An end tag of an empty-body tag
  (`</cfset>`) is a stray end tag too; Lucee reports "can't have an end tag".
- **Mismatched end tags.** An end tag closes the open tags down to the innermost tag of its name: free-body tags
  implicitly, the others as unclosed, with one `mismatchedEndTag` error on the innermost of them however many
  there are. At the end of the file, likewise, only the innermost must-body tag without an end tag gets an
  `unclosed` error. Lucee stops with a mismatch error.
- **A BOM at the start of a template** is a `whitespace` token with no node, as in script. Lucee drops it when it
  reads the file.
- **`<cfset x = new component { … }>`** is accepted. Lucee 7.1.2.195 fails on an inline component inside a tag
  attribute ("missing parent Statement of Statement", probed) but accepts it in script.
- **Backticks in a tag island.** The island ends at the first three backticks that aren't inside a quoted string
  of a `<cf…>` tag which closes on its own line; Lucee also reads backticks inside a string that spans lines as
  string text (01 §4.17, probed: `` ```<cfset y = "a```b">``` `` is one island). So a half-typed
  `` ```<cfset x = "``` `` still ends at its backticks.
- **Nested tag islands** are not read. Lucee parses an island's `<cfscript>` body as script, so three backticks
  there open an island inside the island (probed on Lucee 7.1.2.195: inside `<cfscript>`, the three-level
  `` ```a<cfscript>echo(1);```b<cfscript>echo(2);</cfscript>b```</cfscript>a``` `` compiles). The parser
  ends an island at the first three backticks, so such code gets `unclosed` and `strayEndTag` errors. Found by
  the corpus run in one test of Lucee's own (`CodeIsland.cfc`), never in application code.
- **Not checked:** duplicate, unknown and required attributes, attribute counts, the post-pass evaluator rules
  (`cfelse` outside `cfif`, `cfargument` outside `cffunction`, `cfcomponent` placement …) and unimplemented tags
  (`cfdiv`). Lucee reports them; they are semantic checks for later.
- **Comments are nodes.** A `<!--- --->` in template text is a `Comment` node in the body (and a `cfmlComment`
  token); Lucee drops comments and leaves no node (01 §4.1). The editor needs them for folding, outline and
  formatting, and the tree stays lossless. Text on either side of a comment stays two `Text` nodes, as in Lucee.
  Comments inside a start tag are trivia tokens only.
- **Recovery (ours):** a start tag that isn't closed ends where its attributes end, with one error, and its body is
  read as if it were closed. Text the parser can't read inside a start tag becomes error tokens inside the tag's
  range, with no node. A quoted attribute value with no quote of its kind anywhere after it ends at the end of its
  line. Any number of open tags parses (free-body tags left open in case an end tag follows cost nothing); a tag
  that, once closed, would hold more than 500 nested tags keeps its body as one error node, with one `tooDeep`
  error.
- **Recovery from a missing quote in a start tag (ours):** a quoted value that runs onto a later line and closes
  right before a name that runs into another quote of its kind (`type="struct>⏎<cffunction name="init">`: the
  close is the quote before `init"`), or that starts right after an error, ends at the end of its line. A valid
  multi-line value followed directly by the next attribute (`<cfparam name="x⏎y"default="z">`, probed) is read as
  Lucee does, because `default=` follows, not a quote.
- **Tree shapes** (the conformance adapter maps these to Lucee's): the expression of `cfset`, `cfif`,
  `cfelseif`, `cfreturn`, `cfbreak` and `cfcontinue` is `Tag.expression`; Lucee gives an attribute named `noname`,
  `condition`, `expr` or `label` (a bare `<cfreturn>` has `expr` = `NullLiteral`). `<cfset var x = 1>` is a `Tag`
  with `declaresVar`; Lucee gives an assignment to `LOCAL.X` with `declaration: "var"`. Literal attribute values
  stay as written (`from="1"` is a string, `a=true` an `UnquotedValue`); Lucee casts them to the attribute's type
  from its tag library. A tag that could have an end tag and has none ends at its `>`; Lucee's position ends
  after the tag name (04 §5).
- **`<cfscript` without its `>`** starts its script right after the name, with one error, when what follows
  doesn't read as attributes. **A `<cf…` or `</cf…` tag inside a cfscript body** ends the body with an `unclosed`
  error (a damaged `</cfscript>`), and the template goes on from that tag; Lucee rejects a tag there anyway.

## Script statements

Choices where Lucee fails (the parser reports the error and recovers, or accepts quietly where the brief says so):

- **`else;`** is read as `else` with an empty statement (`EmptyStatement`). Lucee ends the `if` there and reads
  `else;` as a bare variable statement (02 §8 Q7). Lucee runs it, so this is a difference in valid code
  *(conformance: `else-semicolon.cfs`)*.
- **`case` boundary.** The looser rule (`case` not followed by a letter or `_`) ends a case body too, so
  `case 1: y = 1; case"a": …` parses. Lucee accepts `case"a":` only as the first clause (02 §8 Q8).
- **`property name="x" }`** (no `;` before `}`) is accepted without an error. Lucee fails (02 §8 Q3).
- **A property missing its `;`** whose attributes run onto later lines (`property name="x"` then `function f() {}`
  on the next line) ends at the line where it went wrong, with one `expected` error, so the next line is parsed as
  its own statement. Lucee reads attributes across lines and fails at the next non-identifier.
- **`for (i = 0, j = 0; …)`** reports one error for the `, j = 0` (skipped) and keeps the loop. Lucee fails with
  "invalid syntax in for statement" (02 §8 Q4).
- **`function f() return 1;`** and `x = function() return 1;` report a missing `{`: the attribute list takes
  `return`, as in Lucee, which fails too.
- **`public function (a) {}`** (access or modifier words, then `function` with no name) is a `FunctionDeclaration`
  whose name is `Missing`, with its body kept. Lucee fails with "Function name is missing". Without a modifier word
  (`function (a) {}`, `return function (a) {}`) it stays a closure, as in Lucee.
- **A statement before the first `case`**, and a second `default`, are reported. The skipped text is not in the
  tree (its tokens are).
- **Inside `<cfscript>`, `</cfscript>` ends every statement list**, not only the top-level one, and open blocks get
  one `unclosed` error, so the template parser can carry on after the script.
- **Recovery (ours):**
  - in a script component file, a top-level line `word attributes… {` is read as a component whose keyword is
    misspelled, with one error, so its members stay members;
  - `switch (x)` without `{` but followed by `case` or `default` reads the cases, with one error;
  - after one stray `)`, `]` or `}` in a statement list, later ones there are skipped without an error;
  - in a closure inside a tag attribute (`<cfset f = function() {`) and in a cfscript body, a `<cf…` or `</cf…`
    tag at a statement start ends the statements: the closure or the script was left open.

Simplifications that never report code Lucee runs:

- **Tag attribute checks are not done:** unknown attribute names of fixed-attribute tags, missing required
  attributes and repeated attributes are not reported. The tag table has no attribute lists.
- **Single-attribute tags.** Any `name =` after the tag name other than the single attribute, or any `name = "…"`,
  switches to named attributes (the multiple form). Lucee checks `name` against the tag's attribute list. The tags
  whose single attribute is required, so that it may start on the next line, are listed in the parser (`include`,
  `import`, `sleep`, `forward`, `pageencoding`); the tag table doesn't say.
- **Attribute values** of statement-form tags are expressions, except for `component`, `interface` and named
  `import`, whose values are simple values (strings, `#…#` or bare words as `UnquotedValue`). Lucee uses simple values
  wherever the tag's descriptor has `rtexprvalue=false`, which the tag table doesn't carry (so `dump var=x;` gives
  `Identifier x` where Lucee gives the string `"x"`) *(conformance: `script-dump.cfs`)*.
- **Known tags without a script form in the table** (extension tags such as `cfdump`, `cfmail`) are read as
  multiple-attribute tags, as Lucee reads them when their extension is installed. Core tags with no script form
  (02 §5.5) never are.
- **A must-body tag without `{`** that ends at a line break has no body. Lucee takes the next statement as its body.
- **Function declaration prefixes** read all six words as declaration names (Lucee reads words 5 and 6 as plain
  identifiers).
- **The built-in-function-name check** for functions outside components, `static` functions in an interface, and
  `retry`/`rethrow` outside `catch` are not reported (they are checks after the parse, not syntax).

Tree shapes (the conformance adapter maps these to Lucee's):

- **Bare variable statements** (`foo;`, `var x;`) keep their expression; Lucee turns them into an assignment of the
  empty string.
- **`default`** stays where it is written among the cases; Lucee moves it last.
- **`break` / `continue`** are `Break` / `Continue` nodes with the label as a string; Lucee gives `CFMLTag`s.
- **`import path;`** is an `Import` node; Lucee gives a `CFMLTag` `import`.
- **The single value of a single-attribute tag** (`include "a.cfm";`) is an implicit `Attribute` named after the
  tag's single attribute (lower case: `template`, `showerror`), with a zero-width name at the value.
- **`property` and `param` shorthand words** (`property string name;`, `param numeric x = 1;`) are implicit
  `Attribute`s named by the word as written (the value, for `param x = 1`, is the default). Which is the type and
  which the name follows 02 §4.15 and §4.16: two implicit words are the type and the name, one is the name.
- **Call-form attributes without a value** (`cflock(readonly)`) are positional `Argument`s whose value is an
  `Identifier`.
- **`try`, `catch` and `finally` bodies that aren't blocks** are wrapped in a `Block` with the statement's range.
- **A `type="java"` function body** is a `Block` with no statements; its raw Java text is one `text` token.
- **`param` and `property` attributes** are in source order. Lucee reorders them (04 §9: `param` puts the
  shorthand words first and the named attributes in reverse order, `property` the named attributes first).
- **A function without a body** (abstract, or an interface member) has no `body`; Lucee gives an empty block.
  A function's attributes stay attributes; Lucee fills `access` and `returnType` from them (without
  `accessExplicit` or `explicit`), folds `output` to a boolean, gives `returnFormat`, `cachedWithin`,
  `displayName`, `description` … keys of their own and keeps the rest as text in `metadata` (a value-less name
  is `"true"`, or `""` when it has a colon). Parameter hints from a doc comment's `@name` lines are only in
  Lucee's tree.
- **Bodies that aren't blocks** (`if (a) x = 1;`, `while (c) i++;`) stay single statements; Lucee wraps them in a
  `BlockStatement`.

## Expressions

`src/parser/expressions.ts`, against [03-expressions.md](lucee-behaviour/03-expressions.md).

### Parsed differently

- **`1 + f()(2)` is `1 + (f()(2))`.** Lucee applies an immediate call to the whole expression
  parsed so far, so it reads `(1 + f())(2)` (03 §5.11, §8 Q6, reproduced by the probe)
  *(conformance: `immediate-call.cfs`)*. The
  parser treats an immediate call as a postfix of its primary, like every other language. It keeps
  Lucee's line-break rule: a `(` on a new line doesn't call a call result, a parenthesised
  expression or a literal, while a name or member name followed by `(` on the next line is a call,
  as in Lucee (probed: `x = y\n(z).run();` is `y(z).run()`).
- **`a ? .5 : 1` is a ternary.** Lucee reads `? .` as safe navigation to a member named `5` and
  then fails on `:` (03 §5.8, §8 Q5). When a `?` is followed by whitespace or a comment, a `.` and a
  digit, the parser reads a ternary with the number `.5`, and reports nothing. `a?.5` (no space)
  is still safe navigation, as in Lucee.
- **`#` doesn't open a nested `#…#` at the top level of a `#…#`.** Inside `#…#` (in a string, in
  template text, or in an expression) a `#` at an operand position ends the expression, where
  Lucee would parse a nested `#…#`. Inside brackets nested hashes work as in Lucee:
  `#dateFormat(#now()#)#`.
- **`var x` is not a declaration inside an expression.** Lucee's expression grammar turns `var`
  followed by a name into a local declaration wherever an expression is allowed (03 §5.7). The
  expression parser reads `var` as a variable and stops before the name; `var` statements (and
  `<cfset var x = 1>`, a `Tag` with `declaresVar`) are the statement and tag parsers' job.

### Accepted without an error

Lucee runs all of these, or rejects them only after parsing; the parser reports nothing.

- `5++`, `-a++`, `++5`, `f()--`: Lucee drops a postfix on a non-variable and turns a prefix into
  `+ 1` (03 §5.5, §7.3). The tree keeps an `Update` node for each.
- `x = .` is a `NumberLiteral` with `raw` `"."` (Lucee: `0.0`).
- Invalid left sides of `=` (`true = 1`, `(a + b) = 1`, a closure) are not reported: Lucee's rule
  depends on the last primary parsed (03 §5.12) and a linter can check it on the tree. A compound
  assignment is reported only where the probe showed that Lucee rejects it: after an operator
  result (`a + b += 1`) and after a string or number literal (`"a" += 1`).
- Built-in function arity, named and positional arguments mixed in one call, and a literal or an
  assignment used as a function listener: Lucee checks them at compile time (03 §5.11); they need
  the function library, not the grammar.

### Recovery

Lucee stops at the first error; the parser recovers (one error per recovery):

- A missing operand is a `Missing` node with `expected: "expression"` and an `expected` error.
- An unclosed `(`, `[` or `{` ends where the caller's terminator is (`;`, another closing
  bracket, the end of the region, `>` or `/>` in a tag attribute, `#` inside `#…#`), with one
  `unclosed` error on the opening bracket. Junk inside brackets is skipped to the next `,` or the
  closing bracket; a missing `,` between two elements is an `expected` error.
- An unclosed string gives one `unclosed` error and ends at the line break in script, or at the
  end of the region in a tag attribute (`ctx.flags.inTagAttribute`); its text is read without
  interpolation. A closed string may span lines, as in Lucee. When a broken interpolation hides
  the closing quote (`"#a b"`), a quote later on the same line still closes the string and the
  interpolation gets an `expected "#"` error.
- A ternary without `:` gets a `Missing` alternate with `expected: ":"`.
- **A missing or extra quote** swaps what is string and what is code for the rest of the file. A
  string that closes on a later line is kept to its own line (one `unclosed` error) when it starts
  right after an error, or when its closing quote is followed, with no space, by a name and another
  quote of its kind (`"abc;⏎y = "def";`: the close is the quote before `def"`). Valid code does
  neither: `param name="x⏎y"default="z";` (probed) has `default=` after the close.
- **Lists:** a missing `,` at the start of a line, after an error or before a statement word (`var`,
  `return`, `if`, `for`, `while`, `switch`, `try`, `throw`) or a function declaration, ends the list
  as unclosed instead. An unclosed bracket also ends before a line that starts a function
  declaration (`public string function f(`), which never continues an expression.
- **A `{` in expression position that reads better as a block** (its first entry is on a later
  line and the struct reading gives errors, as after a damaged closure header `fnction(a) {`) is
  parsed both ways at the outermost level and the reading with fewer errors is kept; the block
  reading is one `ErrorNode` with one error.
- Past the depth limit (`MAX_DEPTH`) one `tooDeep` error is reported and the rest of the
  construct, brackets and strings balanced, becomes one `ErrorNode`. Brackets and call argument
  lists count as a depth level of their own as well as their elements, so deep bracket nesting
  stops at half the depth of deep parentheses; that keeps the stack use per level low.
- To stay linear on garbage full of quotes and hashes, the string and parenthesis prescans share
  a budget of characters per parse, 8 per character of the region plus 10,000. Memoised prescans
  keep ordinary code well below it (1 MB of dense expressions with strings and arrow functions
  spends less than half a character of budget per character of text), but nothing guarantees
  that a given file stays within it. Once it is spent, for the rest of the parse,
  strings end at the next quote on their line (a valid multi-line string is then reported
  unclosed) and `(…) =>` is no longer an arrow function. The parse is then marked:
  `ParserContext.degraded` and `ParseResult.degraded`. Because the reading then depends on text
  far before it, an incremental reparse must fall back to a full parse when either result is
  degraded.

### Tree differences

For the conformance adapter (04-ast-format.md):

- Names keep their spelling (Lucee upper-cases identifiers and callee names); `NumberLiteral.raw`
  is the source text (`.5`, not `0.5`).
- A string that is only `"#x#"` stays a `StringLiteral` with one `Interpolation` (Lucee gives the
  bare expression). `#x#` in expression position gives the expression itself, without a node for
  the hashes.
- A function listener is kept as `Call.listener` (Lucee's dump drops it).
- `Class::[expr]` is an `Index` with `static: true`; `java:`/`class:` and `cfml:`/`cfc:` before
  static access are `StaticAccess.prefix` `"java"` and `"cfml"`, as for `New.prefix`.
- `new component { … }`: `New.target` is the `component` keyword as an `Identifier`, and the
  `ComponentDeclaration` starts after the keyword.
- An arrow function with an empty body (`() => ;`) has a zero-width empty `Block` as its body.
- `5++` and `++5` keep their `Update` node; Lucee drops a postfix on a non-variable and reads a
  prefix as `5 + 1`. `x ?: y` with a literal `x` stays an Elvis; Lucee keeps only `x`.
- `a[1]` has the `NumberLiteral` as its index; Lucee's key is the string `"1"`.
- `(x)` is a `Paren` node; Lucee has none. `a \= b` is `INTDIV_ASSIGN`; Lucee writes `a = a \ b`.
- Lucee wraps coerced values in `CastExpression` (an `if` test, a bracket key, `#x#` output); the
  tree has none.
- A named argument's `name` is the source text of the name expression (`a.b`, `"my key"`).
