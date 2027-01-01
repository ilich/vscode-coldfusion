# Where the parser differs from Lucee

The parser follows the behaviour documents in `lucee-behaviour/`. This file lists where it knowingly doesn't, and the
choices it makes where Lucee reports an error. The rule behind every choice: never report code that Lucee runs, and
where Lucee fails, report one error and recover.

## Script statements

Choices where Lucee fails (the parser reports the error and recovers, or accepts quietly where the brief says so):

- **`else;`** is read as `else` with an empty statement (`EmptyStatement`). Lucee ends the `if` there and reads
  `else;` as a bare variable statement (02 §8 Q7).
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
  `Identifier x` where Lucee gives the string `"x"`).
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
