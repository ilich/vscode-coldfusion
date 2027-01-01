# Parser deviations from Lucee

Where the editor parser (`src/parser/`) reads code differently from Lucee 7 on purpose, and
where its tree is shaped differently from Lucee's `astFromString()` output. The behaviour of
Lucee is described in [lucee-behaviour/](lucee-behaviour/README.md); the probes cited were run
on Lucee 7.1.2.195.

## Expressions

`src/parser/expressions.ts`, against [03-expressions.md](lucee-behaviour/03-expressions.md).

### Parsed differently

- **`1 + f()(2)` is `1 + (f()(2))`.** Lucee applies an immediate call to the whole expression
  parsed so far, so it reads `(1 + f())(2)` (03 §5.11, §8 Q6, reproduced by the probe). The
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
  `<cfset var x = 1>`) are the statement and tag parsers' job.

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
- Past the depth limit (`MAX_DEPTH`) one `tooDeep` error is reported and the rest of the
  construct, brackets and strings balanced, becomes one `ErrorNode`. Brackets and call argument
  lists count as a depth level of their own as well as their elements, so deep bracket nesting
  stops at half the depth of deep parentheses; that keeps the stack use per level low.
- To stay linear on garbage full of quotes and hashes, the string and parenthesis prescans share
  a budget of characters per parse, 8 per character of the region plus 10,000. Memoised prescans keep ordinary code well below it (1 MB of dense expressions with strings and arrow functions spends less than half a character of budget per character of text), but nothing guarantees that a given file stays within it. Once it is spent, for the rest of the parse,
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
- A named argument's `name` is the source text of the name expression (`a.b`, `"my key"`).
