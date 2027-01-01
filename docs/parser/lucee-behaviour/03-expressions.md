# 03 — CFML expressions (behavioural specification)

Clean-room behavioural description of how Lucee (commit 9276b44) parses CFML
*expressions*. It is written from reading the Lucee sources as data; nothing
here is copied code. Grammar notation, tables, prose and all CFML examples are
original. Citations use `File.java:line` relative to
`core/src/main/java/lucee/transformer/` unless a longer path is given.

Abbreviations used for the main source files:

| Short name | Path |
|---|---|
| `Expr` | `cfml/expression/AbstrCFMLExprTransformer.java` |
| `CFMLExpr` | `cfml/expression/CFMLExprTransformer.java` |
| `SimpleExpr` | `cfml/expression/SimpleExprTransformer.java` |
| `Script` | `cfml/script/AbstrCFMLScriptTransformer.java` |
| `ScriptEntry` | `cfml/script/CFMLScriptTransformer.java` |
| `Tag` | `cfml/tag/CFMLTransformer.java` |
| `Src` | `util/SourceCode.java` |
| `Data` | `cfml/Data.java` |

---

## 1. Overview

### 1.1 Architecture

Lucee's expression parser is a hand-written, **scannerless recursive-descent
parser**. There is no separate tokenizer: every grammar function looks at the
raw character stream through a cursor object (`Src`) and either consumes
characters or restores the cursor. Consequences a re-implementation must
respect (or consciously improve on):

* Keywords and word operators are recognised **by peeking at characters at
  the point where an operator is expected**, not by a token class. A word
  operator such as `and` or `mod` is therefore an ordinary identifier when it
  appears in operand position (see §5.16).
* Backtracking is common: several constructs (lambda, `new`, `java:` prefix,
  inline component, function listener) speculatively parse and rewind
  (`Expr.java:1493-1531`, `Expr.java:1690-1731`, `Expr.java:1028-1076`).
* Whitespace and comments are skipped explicitly by a `comments()` helper
  called after almost every construct (`Expr.java:2210-2215`). Newlines are
  ordinary whitespace except in two places (§5.19).
* A small amount of mutable parser state changes how things parse:
  `allowLowerThan` (whether `>`/`>=` are operators), `mode` (whether the most
  recently parsed primary was a string/number literal), `insideTenaryMiddle`,
  `insideCase`, `insideFunction`, plus settings `dotNotationUpper` and
  `ignoreScopes` (`Data.java:45-66`).

### 1.2 Entry points

| Entry | Used for | Behaviour |
|---|---|---|
| expression *transform* (`CFMLExpr.java:42-53`) | tag attribute expressions (`cfset`, `cfif`, …), `#…#` in tag body text | sets `allowLowerThan = false`, skips comments, parses one **assignment expression** (§4). |
| expression *transformAsString* (`CFMLExpr.java:29-40`, `Expr.java:238-256`) | unquoted tag attribute values when the "handle unquoted attribute value as string" setting is on | sets `allowLowerThan = false`; tries a quoted string, then `#…#`, then a *simple* unquoted word (§5.22). |
| script statements (`ScriptEntry.java:48-63`, `ScriptEntry.java:72-77`) | `<cfscript>`, `.cfc` script bodies | sets `allowLowerThan = true`; each expression statement calls the assignment-expression parser and then skips trailing comments. |
| simple transformer (`SimpleExpr.java:45-140`) | tag attributes declared *not* to accept runtime expressions (e.g. a loop condition string) | reads a quoted string **raw**, without interpolation; `#` only toggles a "quotes do not terminate" region. |

The result of every entry is an expression tree. Parse errors are thrown
immediately (no recovery) with the cursor position (§7).

### 1.3 What is *not* in this file

Statement syntax, tag syntax, tags-in-script, `component`/`function`
declarations, argument declaration metadata and doc comments are in other
parts of the spec. This file describes them only at hand-off points.

---

## 2. Lexical rules

### 2.1 The character view

The reader keeps two views of the source (`Src.java:63-100`):

* the **original text**, used when copying characters into string literals
  and identifiers (so case and newlines are preserved there);
* a **normalised text** used for all *matching*: each character is
  lower-cased, and each of `\n`, `\r`, `\t` is replaced by a space (a CR LF
  pair becomes two spaces).

Therefore:

* All keyword and operator matching is **case-insensitive** (`EQ`, `Eq`,
  `eq` are identical; `NEW`, `Function`, `NULL` likewise).
* **Whitespace** = space, tab, CR, LF. Nothing else (no form feed, no
  non-breaking space, no Unicode spaces) (`Src.java:627-633`).
* "Letter" tests compare the *lower-cased* character with `a`–`z`
  (`Src.java:228-231`). Only ASCII letters count, plus the rare non-ASCII
  characters whose lower-case form is an ASCII letter (for example the Kelvin
  sign lower-cases to `k`). A re-implementation may restrict to ASCII.

### 2.2 Whitespace and comments inside expressions

`comments()` (`Expr.java:2210-2257`) repeatedly skips whitespace and any of:

| Form | Rule |
|---|---|
| `// …` | to the end of the line (LF, CR or CR LF) (`Expr.java:2266-2269`, `Src.java:655-680`). |
| `/* … */` | not nested; an unterminated block comment is an error (`Expr.java:2238-2257`). A comment starting with `/**` is captured as a *doc comment* (unless currently inside a function body) and attached to the next declaration; inside expressions it has no effect. |
| `<!--- … --->` | CFML tag comment, **nestable** (`Tag.java:549-572`). Unterminated is an error. |

All three forms are accepted in **every** context that calls `comments()`,
including expressions inside tag attributes. Consequence (quirk): in
`<cfset x = a // note>` the line comment swallows the rest of the line,
including the `>`. A new parser should keep this behaviour for compatibility
but may warn.

Comments can appear between any two tokens of an expression except inside a
literal, inside an identifier, and between the two characters of a
two-character operator.

### 2.3 Identifiers

```
identStart   = ASCII-letter | "_" | "$" | "€" (U+20AC) | "£" (U+00A3) ;
identPart    = identStart | digit ;
identifier   = identStart { identPart } ;
memberName   = ( identStart | digit ) { identPart } ;   (* after "." or "::" *)
```

(`Expr.java:1884-1915`, `Src.java:247-250`). Notes:

* `memberName` may start with a digit: `a.1`, `row.2nd` are valid member
  accesses (`Expr.java:1571`, identifier called with "first can be number").
* Top-level identifiers cannot start with a digit because the number rule is
  tried first (§5.1).
* Hyphens, dots and colons are never part of an identifier in expressions.
* The identifier's original spelling is kept; whether it is upper-cased in the
  tree depends on the `dotNotationUpper` setting (§5.9); the default is on, so `x` becomes `X` (probed).

### 2.4 Numbers

```
number    = ( digits [ "." [ digits ] ] | "." [ digits ] ) [ exponent ] ;
digits    = digit { digit } ;
exponent  = ( "e" | "E" ) [ "+" | "-" ] digits ;
```

Exact behaviour (`Expr.java:1217-1296`):

* A number starts at a digit **or at a `.`**. A leading `.` gets an implied
  `0` (`.5` → `0.5`).
* After the dot, missing fraction digits are replaced by `0`:
  `5.` → `5.0`; a lone `.` in operand position even yields `0.0` (quirk).
* An exponent is only read if (a) there was no dot, or (b) the fraction had at
  least one digit. `1e3`, `1.5e-3`, `2E+4` are numbers; `1.e5` is `1.0`
  followed by the identifier `e5` (error).
* The exponent is only taken if a digit follows `e`, `e+` or `e-`; otherwise
  the `e` (and sign) is given back: `1e` is the number `1` followed by `e`.
* **No** hex (`0x1F`), octal, binary (`0b1`), numeric separators (`1_000`),
  type suffixes, or `Infinity`/`NaN` literals. `0x1F` parses as `0` then
  fails on `x1F`.
* Leading zeros are kept in the text (`007`); the literal text is handed to
  a number constructor (`bytecode/BytecodeFactory.java:145-152`); it is a
  decimal value (open question Q1 on precision).
* Numbers never carry a sign; `-1` is unary minus applied to `1` (§5.4).
* Because the dot belongs to the number, `1.toString()` is **not** a member
  call: it reads `1.` (= `1.0`) and then fails on `toString`. Use
  `(1).toString()` or `1.0.toString()`.

### 2.5 Strings

Delimited by `"` or `'`. Inside, the same quote doubled is a literal quote;
`##` is a literal `#`; a single `#` starts an interpolated expression. There
are **no backslash escapes** (`\n` is two characters). Strings may span lines;
line breaks are kept verbatim. Full rules in §6.

### 2.6 Keywords with literal meaning

| Spelling (any case) | Meaning | Condition |
|---|---|---|
| `true`, `false` | boolean literal | always, as a full identifier (`Expr.java:1336-1360`) |
| `null` | null constant | only if the next character (after whitespace/comments) is **not** `.` or `[` (`Expr.java:1340`); `null.x` / `null[1]` is a variable named `null`. |
| `yes`, `no` | **not** literals in expressions | they are ordinary variable names (the source header comment claiming otherwise is outdated). |

### 2.7 Operator spellings (symbols)

Longest-match is *not* automatic; each grammar level checks specific
sequences. The full list of symbol sequences recognised anywhere in the
expression grammar:

```
=  ==  ===  !=  !==  <>  <  <=  >  >=  !  &&  ||  &  &=
+  -  ++  --  +=  -=  *  *=  /  /=  \  \=  %  %=  ^
?  ?:  ?.  :  ::  =>  (  )  [  ]  {  }  ,  .  #
```

Not recognised: `??`, `?.[`, `->`, `**`, `<<`, `>>`, `>>>`, `|`, `~`,
`^=` (power-assign), `instanceof`, `typeof`, `in`, `delete`, `void`,
spread `...`. (`instanceof` is not an operator anywhere in the expression
transformer — verified by search of the transformer package.)

---

## 3. Operator precedence and associativity

Levels from **lowest** (binds loosest) to **highest** (binds tightest). Each
row is one grammar function; "src" points at it.

| # | Level | Operators (any case for words) | Assoc. | Operand parsed by | src |
|---|---|---|---|---|---|
| 1 | assignment | `=` | right | left: level 2; right: level 1 | `Expr.java:337-361` |
| 1b | trailing call | `( … )` applied to the whole result (see §5.11) | left, repeated | — | `Expr.java:363-379` |
| 2 | conditional | `c ? a : b`, Elvis `a ?: b` | right | cond: level 3; branches: level 1 | `Expr.java:382-427` |
| 3 | implication | `imp` | left | level 4 | `Expr.java:437-444` |
| 4 | equivalence | `eqv` | left | level 5 | `Expr.java:454-461` |
| 5 | exclusive or | `xor` | left | level 6 | `Expr.java:471-478` |
| 6 | or | `or`, `\|\|` | left | level 7 | `Expr.java:489-497` |
| 7 | and | `and`, `&&` | left | level 8 | `Expr.java:508-516` |
| 8 | logical not (prefix) | `not`, `!` | right (prefix, repeatable) | level 8, else level 9 | `Expr.java:527-540` |
| 9 | comparison | `eq` `equal` `is` `==` `===` · `neq` `not equal` `is not` `!=` `!==` `<>` · `gt` `greater than` · `gte` `ge` `greater than or equal to` `>=` · `lt` `less than` `<` · `lte` `le` `less than or equal to` `<=` · `contains` `ct` · `does not contain` `nct` · (`>` and `>=` only when `allowLowerThan`) | left | level 10 | `Expr.java:552-730` |
| 10 | concatenation | `&`, compound `&=` | left (`&=` right) | level 11 | `Expr.java:741-765` |
| 11 | additive | `+`, `-`, compound `+=` `-=` | left (compound right) | level 12 | `Expr.java:775-805` |
| 12 | modulus | `mod`, `%`, compound `%=` and `mod=` | left (compound right) | level 13 | `Expr.java:816-838` |
| 13 | multiplicative | `*`, `/`, `\` (integer division), compound `*=` `/=` `\=` | left (compound right) | level 14 | `Expr.java:848-890` |
| 14 | power | `^`, `exp` | **left** | level 15 | `Expr.java:901-910` |
| 15 | postfix | `++`, `--` (at most one) | — | level 16 | `Expr.java:912-932` |
| 16 | prefix sign / pre-inc | `-`, `+`, `--`, `++` (exactly one) | — | level 17 | `Expr.java:940-971` |
| 17 | primary + member chain | literals, variables, calls, `.x`, `?.x`, `[e]`, `::`, `new`, closures, lambdas, `[…]`, `{…}`, `( … )`, `#…#` | left | — | `Expr.java:994-1100`, `1544-1650` |

Compound assignments at levels 10–13 take a **full level-1 expression** on the
right and are only recognised when the operand immediately to their left is a
*variable* (§5.13).

### 3.1 Precedence facts that differ from C/JavaScript

Write tests for each of these:

1. `mod`/`%` binds **looser** than `*` `/` `\`:
   `10 % 4 * 2` is `10 % (4 * 2)` = 2. (Lucee documents this in a comment at
   `Expr.java:835-837`.)
2. `mod` binds **tighter** than `+`/`-`: `1 + 7 mod 4` = `1 + 3`.
3. `&` (concatenation) binds looser than `+`/`-`: `"a" & 1 + 2` → `"a3"`.
4. Comparison binds looser than `&`: `"a" & "b" eq "ab"` is `("a" & "b") eq "ab"`.
5. `!`/`not` binds looser than comparison: `!a == b` means `!(a == b)`,
   `not x eq 1` means `not (x eq 1)`.
6. `^` is left-associative: `2 ^ 3 ^ 2` = `(2^3)^2` = 64.
7. Unary minus binds tighter than `^`: `-2 ^ 2` = `(-2)^2` = 4.
8. Comparisons chain left to right: `a lt b lt c` = `(a lt b) lt c`.
9. `imp` is the loosest boolean operator; `eqv` and `xor` sit between it and `or`.
10. Ternary condition is parsed at level 3, so an assignment in the condition
    needs parentheses; branches are level 1, so `c ? x = 1 : y = 2` assigns.

---

## 4. Grammar

Notation: `{ x }` zero or more, `[ x ]` optional, `|` alternatives, `"…"`
case-insensitive literal text, `WS` = whitespace/comments (skipped between all
tokens unless marked `NOWS`). `¬word` means "not followed by a letter or `_`";
`¬var` means "not followed by a letter, digit, `_` or `$`" (see §5.16 for why
these differ).

```ebnf
expression      = assignment ;

assignment      = conditional [ "=" assignment ]              (* §5.12 *)
                  { callSuffix memberChain } ;                  (* §5.11 *)
callSuffix      = NO_NEWLINE_BEFORE "(" argList ")" ;

conditional     = impExpr [ "?" ( ":" assignment                (* Elvis *)
                                | assignment ":" assignment ) ] ;  (* ternary *)

impExpr         = eqvExpr  { "imp"¬word  eqvExpr } ;
eqvExpr         = xorExpr  { "eqv"¬word  xorExpr } ;
xorExpr         = orExpr   { "xor"¬word  orExpr } ;
orExpr          = andExpr  { ( "||" | "or"¬word )  andExpr } ;
andExpr         = notExpr  { ( "&&" | "and"¬word ) notExpr } ;
notExpr         = ( "!" (*not followed by "="*) | "not"¬word ) notExpr
                | comparison ;

comparison      = concat { compOp concat } ;
compOp          = "==" "=" | "==" | "!==" | "!=" | "<>" | "<=" | "<" (*not "</"*)
                | ">=" | ">"                          (* only if allowLowerThan *)
                | "eq" [ "ual" ] ¬var | "is"¬var [ WS+ "not"¬var ]
                | "neq"¬var | "not" WS+ "equal"¬var
                | "gt"¬var | "gte"¬var | "ge"¬var
                | "greater" WS+ "than"¬var [ WS+ "or" WS+ "equal" WS+ "to"¬var ]
                | "lt"¬var | "lte"¬var | "le"¬var
                | "less" WS+ "than"¬var [ WS+ "or" WS+ "equal" WS+ "to"¬var ]
                | "contains"¬var | "ct"¬var | "nct"¬var
                | "does" WS+ "not" WS+ "contain"¬var ;

concat          = additive { "&" (*not "&&"*) ( NOWS "=" assignment  (*if lhs is variable*)
                                              | additive ) } ;
additive        = modulus { ( "+" | "-" ) ( NOWS "=" assignment   (*if lhs is variable*)
                                          | modulus ) } ;
modulus         = multiplicative { ( "%" | "mod"¬word )
                                   ( NOWS "=" assignment          (*if lhs is variable*)
                                   | multiplicative ) } ;
multiplicative  = power { ( "*" | "/" (*not "/>"*) | "\" )
                          ( NOWS "=" assignment                   (*if lhs is variable*)
                          | power ) } ;
power           = postfix { ( "^" | "exp"¬word ) postfix } ;
postfix         = prefix [ "++" | "--" ] ;                       (* §5.5 *)
prefix          = "--" primary | "++" primary                   (* pre-inc/dec *)
                | "-" primary | "+" primary                     (* sign *)
                | primary ;

primary         = string        memberChain
                | number        memberChain
                | inlineComponent                               (* §5.17 *)
                | closure                                       (* §5.14 *)
                | lambda                                        (* §5.15 *)
                | dynamic                                       (* §5.7–5.10 *)
                | "#" assignment "#"                            (* §5.21 *)
                | "[" arrayOrOrdered "]" memberChain
                | "{" structBody "}" memberChain ;

dynamic         = [ javaPrefix ] head [ newSuffix ] memberChain [ staticAccess ] ;
head            = "true" | "false" | "null" (*see 2.6*)
                | "(" assignment ")"
                | "var" identifier                               (* local declaration *)
                | identifier "(" argList ")" [ listener ]         (* function call *)
                | scopeName
                | identifier ;
javaPrefix      = ( "java" | "class" | "cfml" | "cfc" ) ":" ;   (* only for static access, §5.10 *)
newSuffix       = (* when head is the bare identifier "new": *)
                  [ ("java:"|"class:"|"cfml:"|"cfc:") ] componentPath "(" argList ")" ;
componentPath   = memberName { "." memberName } | string ;

memberChain     = { "[" assignment "]"      [ "(" argList ")" [ listener ] ]
                  | ( "." | "?" "." ) memberName [ "(" argList ")" [ listener ] ] } ;
staticAccess    = "::" ( memberName | "[" assignment "]" ) memberChain ;

argList         = [ argument { "," argument } ] ;                (* no trailing comma *)
argument        = assignment [ ":" assignment ] ;                (* §5.11 *)
listener        = ":" assignment ;   (* only if prev char is ")" and not in case/ternary-middle *)

arrayOrOrdered  = ":" | "=" | [ argument { "," argument } [ "," ] ] ;  (* trailing comma ok *)
structBody      = [ argument { "," argument } [ "," ] ] ;
```

Notes on reading the grammar:

* `primary` alternatives are tried **in the listed order**
  (`Expr.java:994-1100`). If none matches, the error "invalid construct" is
  raised at the current position.
* The `memberChain` after `dynamic` is parsed with static-access detection
  enabled; after strings, numbers and literals it is parsed without
  (`Expr.java:998`, `1004`, `1045`, `1089`, `1094`).
* `postfix`/`prefix`/compound alternatives have semantic conditions
  ("operand is a variable") that the grammar cannot express; see §5.5 and §5.13.

---

## 5. Per-construct rules

### 5.1 Primary dispatch order

At a primary position the parser tries, in order (`Expr.java:994-1100`):

1. string literal (current char `"` or `'`);
2. number (current char digit or `.`);
3. inline component (`new` WS `component` followed by space or `{`);
4. closure (`function` WS? `(`);
5. lambda (`(`…`)` WS? `=>`, or `identifier` WS? `=>`);
6. *dynamic*: identifier-based expression or parenthesised expression;
7. `#…#`;
8. array / ordered-struct literal `[ … ]`;
9. struct literal `{ … }`.

Implication: something like `function` followed by `(` is *always* a closure;
`(a, b)` followed by `=>` is always a lambda. A leading `.` is always a number.

### 5.2 Literals

```cfml
x = "double";  y = 'single';  z = 42;  w = 3.14;  v = .5;  u = 1e6;
t = TRUE;  f = false;  n = null;
```

* Booleans/null are recognised only as whole identifiers (`trueish` is a
  variable).
* A boolean literal can take a member chain: `true.toString()` is a member
  call on the literal (`Expr.java:1042-1045`).
* A number or string literal takes a member chain directly:
  `"abc".len()`, `"a,b".listToArray()`, `3.5.round()`.

### 5.3 Parentheses

`( assignment )` — the inner expression is a full assignment expression, so
`(x = 5)` is allowed and yields the assigned value (`Expr.java:1317-1325`).
A member chain may follow: `(a ?: b).len()`, `(1).toString()`.
Before the parenthesised expression is tried, the lambda rule gets a chance
(§5.15); it rewinds if no `=>` follows.

### 5.4 Unary sign and pre-increment

`prefix` (`Expr.java:940-971`):

| Input | Result |
|---|---|
| `-e` | numeric negation of `primary` |
| `+e` | numeric identity (unary plus) |
| `--v` where `v` is a variable | pre-decrement of `v` |
| `++v` where `v` is a variable | pre-increment of `v` |
| `--e` / `++e` where `e` is not a variable | `e - 1` / `e + 1` (no error!) |

* There is exactly **one** prefix operator; its operand is a `primary`, not
  another prefix. So `- -5`, `-!x` and `+-x` are syntax errors; write
  `-(-5)`. (`!-x` is fine, because `!` sits at a lower level.)
* `--` must be two adjacent characters; `- -x` is one minus followed by an
  invalid primary.
* Whitespace/comments are allowed between the sign and its operand.

### 5.5 Postfix `++` / `--`

After the prefix level, if the next two characters are `++` or `--`
(`Expr.java:912-920`):

* if the operand is a **variable** → post-increment / post-decrement;
* **otherwise the two characters are consumed and silently ignored** (quirk;
  e.g. `5++` is `5`, and `1--1` becomes `1` followed by a stray `1`, which
  then fails at statement level). A new parser should report an error here.
* A negated operand is not a variable: `-a++` drops the `++` (quirk).
* Only one postfix operator; `a++++` fails.
* Whitespace (including a newline) is allowed between operand and `++`
  because trailing comments are skipped after every primary. So
  ```cfml
  a
  ++b
  ```
  parses as `a++` followed by `b` (and then a missing-semicolon error or a
  new statement, depending on the statement parser).
* `a--b` is `a--` followed by `b` (not `a - (-b)`); `a - -b` is needed.

### 5.6 Binary operators, spacing and word boundaries

* Symbol operators need no surrounding space: `a+b`, `a&b`, `a<b`.
* A word operator is recognised only at an **operator position** (after a
  complete operand), and only if the word is not immediately followed by a
  word character (see the two boundary kinds in §5.16).
* Multi-word operators (`greater than`, `less than or equal to`,
  `does not contain`, `not equal`, `is not`) require **at least one whitespace
  character between the words** (`Src.java:486-605`). Comments between the
  words are *not* accepted (only raw whitespace is skipped there). Newlines
  count as whitespace, so `a is\nnot b` works.
* `eq`, `gt`, `lt`, `neq`, … must not be followed by a letter, digit, `_` or
  `$`. `and`, `or`, `xor`, `eqv`, `imp`, `mod`, `exp`, `not` must only not be
  followed by a letter or `_` — so `x mod2` is `x mod 2` and `a and1` is
  `a and 1`, whereas `a eq1` is not an operator (the expression ends at `eq1`).
* `equal` is accepted as a spelling of `eq` (`Expr.java:576-588`);
  `equals` is not.
* `ge` and `le` are accepted as aliases of `gte` / `lte` (`Expr.java:657`, `697`).
* `<>` is not-equal. `<` is *less than* unless followed by `/` (so that a
  closing tag `</cfif>` ends the expression) (`Expr.java:603-622`).
* `>` and `>=` are operators **only** when `allowLowerThan` is true, i.e. in
  script and inside an expression-level `#…#` (§5.21, `Expr.java:624`,
  `2158-2161`). In tag attributes and in `#…#` of tag body text they end the
  expression (they close the tag), so use `gt`/`gte` there. `<` and `<=` are
  accepted everywhere.
* `/` is division unless immediately followed by `>` (self-closing tag end)
  (`Expr.java:858`). `//` and `/*` are comments, never division.
* `===` / `!==` are strict (type-sensitive) equality / inequality; `==` and
  `!=` are the loose versions (`Expr.java:591-601`).
* `&&` is logical and, a single `&` is concatenation (`Expr.java:744`).
* `\` is integer division (`Expr.java:863-866`).
* `exp` is a word spelling of `^` (`Expr.java:905`).

Examples:

```cfml
a = 10 mod 3;          // 1
b = 7 \ 2;             // 3
c = 2 exp 10;          // 1024
d = x GREATER THAN OR EQUAL TO 5;
e = name DOES NOT CONTAIN "bob";
f = list ct "x";
g = a IS NOT b;        // same as a NEQ b
h = a <> b;            // same as a NEQ b
i = p IMP q;           // boolean implication
```

### 5.7 Variables and scopes

A `dynamic` expression starting with an identifier produces a **variable**
(a chain of members on an optional scope) unless it is a literal keyword, a
call or a special form (`Expr.java:1310-1377`, `1781-1806`).

Scope names are recognised only as the **first** identifier
(`Expr.java:1819-1873`), case-insensitively:

| Always recognised | Recognised unless "ignore scopes" is set |
|---|---|
| `local`, `variables`, `request`, `server`, `thread`, `arguments`, `var` (special, below) | `cgi`, `url`, `form`, `session`, `application`, `client`, `cookie` |

Everything else — including `this`, `super`, `static`, `caller`,
`attributes`, `thistag`, `cluster` — is an ordinary first member, resolved at
runtime. The parser does not treat them specially (except `super` before
`::`, §5.10).

`var` handling (`Expr.java:1825-1839`): if `var` is followed (after
whitespace/comments) by an identifier, the pair becomes a **local-scope
declaration** of that identifier; `var local` refers to the local scope
itself, so `var local.x = 1` targets `local.x`. If `var` is not followed by an
identifier (`var = 1`, `var.x`), it is an ordinary variable named `var`. This
is done in the expression grammar, so it is accepted wherever an expression
is; restricting where `var` may appear is a statement-level concern.

Member access (`Expr.java:1544-1622`):

* `.name` — `name` is a `memberName` (may start with a digit, may be any
  keyword: `a.new`, `a.default`, `a.function`). Whitespace/comments are
  allowed on both sides of the dot, so fluent chains across lines work:
  ```cfml
  q = queryBuilder
      .from("users")
      .where("id", 1);
  ```
* `[expr]` — any assignment expression; its value is converted to a string
  key. Whitespace allowed inside. There is **no newline sensitivity**:
  `a\n[1]` is `a[1]`.
* The chain is left-associative and unlimited: `a.b[c].d()["e"]`.

### 5.8 Safe navigation `?.`

`a?.b` (`Expr.java:1566`, `1595-1621`):

* Written as `?` then `.` — whitespace/comments **between** `?` and `.` are
  allowed (the reader skips spaces between the two characters), which creates
  an ambiguity with the ternary operator: `c ? .5 : 1` is read as safe
  navigation to member `5` and then fails on `:` (quirk — a new parser should
  prefer ternary when `?` is followed by whitespace and `.digit`, or at least
  produce a clear error). Probed on Lucee 7.1.2.195: Lucee fails on it, see the open questions.
* After `?.` a `memberName` is required; `a?.[k]` and `a?.()` are errors.
* Semantics recorded in the tree: the member *before* `?.` is evaluated
  safely and the member after it is marked optional. Chains `a?.b?.c()` work.
* Applies after any primary, including strings and numbers (`"x"?.len()`).

### 5.9 Case of keys

* Dotted member names and the first identifier are upper-cased in the tree
  when the `dotNotationUpper` setting is on (the default in classic Lucee
  config); otherwise they keep their original case (`Expr.java:1576`,
  `1897-1898`).
* Bracket keys (`a["Key"]`) always keep their case (`Expr.java:1928`).
* Function names called as UDFs keep their original case regardless of the
  setting (`Expr.java:1995-2001`).
* For an LSP/AST, always preserve the original spelling and store the
  setting-dependent normalisation separately.

### 5.10 Static access `::` and Java/CFML prefixes

```cfml
x = MyComponent::staticVar;
y = my.pkg.Util::helper(1, 2);
z = super::counter;
s = java:java.lang.System::currentTimeMillis();
t = cfml:my.pkg.Util::VERSION;
```

Rules (`Expr.java:1627-1688`, `1028-1076`, `1333-1369`):

* `::` is only looked for after a *dynamic* expression's member chain. The
  left side must be a variable; otherwise "invalid syntax before `::`".
* The parser then **re-reads** the left side from its start as a *component
  path*: dotted `memberName`s (comments allowed around dots) or a string
  literal. Brackets, calls or scopes-as-keywords are not part of the path:
  `a["b"]::c` is an error. (The string-literal form cannot actually be reached
  because `::` is not checked after string primaries; treat
  `"a.b"::c` as unsupported.)
* `super::x` refers to the parent component's static scope.
* After `::` comes either a `memberName` (no dot needed) or `[expr]`, then an
  ordinary member chain: `Foo::bar`, `Foo::bar()`, `Foo::cfg.key`,
  `Foo::["x"]`.
* Optional prefix `java:`/`class:` (Java class) or `cfml:`/`cfc:` (component)
  may precede the path. The prefix word is a bare identifier followed
  (after optional whitespace) by `:`. It only takes effect if a `::` access
  follows; otherwise the parser rewinds and re-parses from the prefix word as
  a normal expression. This keeps struct literals like
  `{ java: 1, class: [1, 2], cfml: x }` working (`Expr.java:1033-1039`,
  `1067-1075`).

### 5.11 Function calls and arguments

**Call forms.**

| Form | Example | Source |
|---|---|---|
| top-level name | `len(s)` | `Expr.java:1784-1793` |
| method on any value | `obj.save()`, `"x".ucase()`, `[3,1].sort("numeric")` | `Expr.java:1606-1610` |
| computed method name | `obj[methodName](arg)` | `Expr.java:1606-1610` |
| static method | `Util::fmt(x)` | §5.10 |
| immediate call of a result | `getHandler()(evt)`, `(fn)(1)`, `makeAdder(1)(2)` | `Expr.java:363-379` |

* Whitespace/comments — **including newlines** — are allowed between a
  function name and its `(`, and between a member name and `(`.
* **Immediate calls** (calling the value of an expression) are handled at the
  assignment level: after a complete assignment-level expression, as long as
  the next character is `(` **and there is no line break between the previous
  token and `(`** (only spaces/tabs may intervene; a comment before the `(`
  defeats the newline check), the whole expression so far is called, then a
  member chain may follow; this repeats (`Expr.java:363-379`). Because this
  sits at the lowest level, `1 + f()(2)` is parsed as `(1 + f())(2)` (quirk;
  only matters in contrived code). A new parser should model the immediate
  call as a postfix on the primary, but **must** keep the "no newline before
  `(`" rule so that

  ```cfml
  x = f()
  (z).run();
  ```

  remains two statements. The rule is only for immediate calls: a name or a
  member name followed by `(` on the next line **is** a call. Probed on Lucee
  7.1.2.195: `x = y\n(z).run();` is one statement, `y(z).run()`, and
  `x = a.b\n(1);` calls `a.b(1)`, while `x = f()\n(1);` and `x = (a)\n(1);`
  are two statements.

**Argument list** (`Expr.java:2096-2142`):

* `(` `)` — empty.
* Arguments separated by `,`; **no trailing comma** (`f(1,)` is an error),
  no empty arguments (`f(1,,2)`).
* Each argument is an assignment expression optionally followed by
  `: value` (`Expr.java:306-327`):

| Written | Becomes |
|---|---|
| `f(x)` | positional |
| `f(name = v)` | named `name` |
| `f(name : v)` | named `name` |
| `f("my key" = v)` / `f('k': v)` | named, string key |
| `f(a.b = v)` | named with a *dotted* name (becomes a key path, see §5.12) |
| `f(x += 1)`, `f(x %= 2)` | positional (compound assignments are not names) |
| `f(null = 1)` | named `null` |

* Because the name part is parsed as a full expression first, `f(a ? b : c)`
  is a positional ternary, not a named argument.
* **Mixing** named and positional arguments is *not* a parse error; it is
  rejected later at compile time ("cannot mix named and unnamed arguments")
  (`bytecode/expression/var/VariableImpl.java:1053-1064`,
  `bytecode/expression/var/Call.java:66-68`). An LSP should report it as a
  diagnostic.
* `argumentCollection = s` is an ordinary named argument for the parser; its
  special meaning is runtime behaviour.

**Function listener** (Lucee-specific; `Expr.java:2066-2094`): immediately
after a call or a `new X(…)` (the previous non-space character is `)`), a `:`
followed by an expression attaches a *listener* to that call. Probed on Lucee
7.1.2.195: `new Query():function(result, error) {…}` compiles (astFromString
leaves the listener out), while `(a):g` is an error, so a parenthesised
expression takes none:

```cfml
loadData() : function(result, error) { log(result); };
```

* Not recognised inside a `case` expression or inside the middle part of a
  ternary (where `:` has another meaning).
* The listener expression must not be a literal (string, number, boolean,
  other) and must not be an assignment (the latter is reported as a probable
  typo of `;`). Both are parse errors.
* Consequence for struct literals: `{ a: f() : g }` attaches `g` as listener
  to `f()`.

**Built-in functions (function library effects).** For a *top-level* call
name (not methods, not computed names), the parser looks the name up,
case-insensitively, in the function library (`Expr.java:1946-2064`,
`library/function/FunctionLib.java:66-67`). If found, the call becomes a
built-in call and:

* **Arity is checked at parse time.** Too many arguments (more than the
  declared arguments for fixed-argument functions, or more than the declared
  maximum for dynamic ones) or too few (fewer than the declared minimum, all
  arguments counted, named or not) raises a parse error naming the function
  (`Expr.java:2020-2046`). `len()` therefore fails to compile.
* For fixed-argument functions each positional argument is tagged with the
  library's declared type of that position (used for casting, not parsing).
* For dynamic-argument functions with declared defaults, the defaults are
  added as named arguments (AST side effect).
* Function-specific compile-time evaluators run
  (`cfml/evaluator/func/impl/*.java`). Those that matter to a parser/LSP:

| Function | Compile-time effect |
|---|---|
| internal array literal (`[…]`) | switches to ordered struct if the first element is named; all-or-nothing naming enforced (`LiteralArray.java`) |
| internal struct literal (`{…}`) | shorthand keys; see §5.18 (`LiteralStruct.java`) |
| `isDefined("a.b")` with a literal string | the string is pre-split into scope + key path (`IsDefined.java`) |
| `isNull(x)` | the variable argument is evaluated without throwing when undefined (`IsNull.java`) |
| `structKeyExists(s, "k")` | literal key pre-computed (`StructKeyExists.java`) |
| `valueArray(q, col)` (2 args) / `valueList(q, col, d)` (3 args) | silently re-targets another internal function (`ValueArray.java`, `ValueList.java`) |
| `queryExecute(...)` assigned to a variable | the target variable name is appended as an implicit argument (`QueryExecute.java`) |
| `precisionEvaluate(a + b)` | arithmetic in the argument is compiled with big-decimal precision (`PrecisionEvaluate.java`) |
| `getTickCount("nano")` etc. | literal unit converted to a constant (`GetTickCount.java`) |
| `arrayToList(x)` | hint that the argument is a collection (`ArrayToList.java`) |

* A user-defined function with the same name as a built-in is still parsed as
  the built-in call at top level (the library wins at parse time).
* Internal hidden library functions used by the parser itself:
  `_literalArray`, `_literalStruct`, `_literalOrderedStruct`,
  `_createComponent`, `_getStaticScope`, `_getSuperStaticScope`
  (`resource/fld/core-base.fld`, e.g. lines 68, 2988, 3036, 14330, 14343).
  A new parser should model these as dedicated AST node kinds rather than
  function calls.

Member calls (`x.foo()`) are never checked against the library at parse time;
member-function dispatch (`"abc".len()`) is runtime behaviour.

### 5.12 Assignment

`assignment = conditional [ "=" assignment ]` (`Expr.java:337-361`).

* Right-associative chaining: `a = b = c = 0`.
* Valid left-hand sides when the last primary parsed was *not* a
  string/number literal:
  * any **variable** (with scope, dots, brackets), including `var x`,
    `local.x`, `Foo::x`. The parser's notion of "variable" is broad: a call
    chain (`f() = 1`, `a.b() = 1`) and even an array/struct literal
    (`[1] = 2`, which is internally a call to a hidden function) pass the
    parser and are only rejected, if at all, later;
  * the bare `null` keyword, converted into a variable named `null`.
* **Dynamic-name assignment**: if the *most recently parsed primary* on the
  left was a string or number literal, the assignment is a "dynamic
  assignment" whose target name is the *value* of the left expression at
  runtime:
  ```cfml
  "user_#id#" = data;      // variable whose name is computed
  "a.b" = 1;               // sets a.b via the name string
  ```
  Because only the last primary is checked, `prefix & "x" = 1` is also a
  dynamic assignment to the concatenated name (quirk).
* Anything else on the left — operator results such as `(a + b) = 1`,
  boolean literals (`true = 1`), closures — raises "invalid assignment
  left-hand side" at the position after the right-hand side. An LSP should
  additionally flag call results and literals as invalid targets.
* `==` is consumed earlier as comparison, so `a == b` is never an assignment.
* Assignment is an expression: `if ((n = next()) neq "")` works;
  `f(x = 1)` is a *named argument*, not an assignment (see §5.11).

At statement level (hand-off, `Script.java:2575-2584`): an expression
statement that is just a bare variable (`x;`, `var y;`) is turned into an
assignment of "empty" (declaration). Access modifiers / `final` before an
expression statement in a component body require the expression to be an
assignment (`Script.java:2586-2598`).

### 5.13 Compound assignment

| Operator | Meaning | Source |
|---|---|---|
| `&=` | `v = v & rhs` | `Expr.java:748-757` |
| `+=`, `-=` | `v = v ± rhs` | `Expr.java:792-798` |
| `*=`, `/=` | `v = v ×/÷ rhs` | `Expr.java:876-886` |
| `\=` | `v = v \ rhs` | `Expr.java:881-885` |
| `%=`, and the word form `mod=` | `v = v mod rhs` | `Expr.java:826-833` |

* The operator character and `=` must be adjacent (`+ =` is an error); for the
  word form, `mod` must be directly followed by `=` after the `mod`
  boundary check, i.e. `x mod= 3` works but `x mod = 3` is `x mod (= 3)` →
  error.
* Only recognised when the operand **immediately to the left at that
  precedence level** is a variable. Probed on Lucee 7.1.2.195: `a + b += 1`
  and `a * b += 1` are errors (the operand to the left of `+=` is `a + b`),
  `"a" += 1` is an error, while `(a) += 1`, `f() += 1` and `a.b[1] += 1`
  parse (`PLUS_ASSIGN`). `a & b += 1` is `a & (b += 1)`, because `b` is the
  left operand at the additive level.
* The right-hand side is a full assignment expression (right-associative):
  `a += b -= 1`.
* There is no `^=`, `&&=`, `||=`, `??=`.

### 5.14 Closures (anonymous functions)

```cfml
add = function(required numeric a, b = 1) { return a + b; };
fn  = function() localmode="modern" { x = 1; };
```

(`Expr.java:1455-1466`, `Script.java:1104-1283`)

* Triggered by `function` (any case) followed by optional whitespace and `(`.
  No name is allowed between `function` and `(` in expression position.
* Parameter list: the script function-argument grammar (part "functions"):
  optional `required` and `final` modifiers, optional type, name, optional
  default introduced by `=` or `:`, then optional attribute pairs
  (`Script.java:956-1101`).
* After `)`, optional attributes (`name=value` pairs) may appear before the
  body.
* The body is **one statement** parsed in function context — normally a
  `{ … }` block.
* A closure does not consume a preceding doc comment.
* In expression-statement position a closure/lambda stays an expression
  (the compiler later rejects an unused one) (`Script.java:2600-2603`).

### 5.15 Lambdas / arrow functions

```cfml
double = (x) => x * 2;
inc    = n => n + 1;
sum    = (numeric a, numeric b = 0) => { return a + b; };
noop   = () => ;
```

(`Expr.java:1493-1531`, `Script.java:1452-1514`)

* Forms: `( params ) WS? => body` and `identifier WS? => body`
  (single untyped parameter, no parentheses). Between `)` (or the single
  name) and `=>` only raw whitespace is allowed, not comments.
* Parameters use the same grammar as closures (types, `required`, defaults).
* Body:
  * `{` → a block statement (function context);
  * end of input, `;`, `)`, `,`, `}`, `]` or a closing tag of the enclosing
    tag → **empty body**, returns null;
  * otherwise an optional `return ` keyword (with a following space) and then
    one **assignment expression** whose value is returned.
* The expression body extends as far as an assignment expression goes, so
  `f = x => x + 1, y` is not possible in a list context without parentheses;
  in `arr.map(x => x * 2, true)` the `,` ends the lambda body.
* `->` is **not** supported. Async/generator arrows do not exist.
* Speculative: if the parameter list fails to parse, or no `=>` follows, the
  parser rewinds and tries the next primary alternative (so `(a + b)` and
  `(a)` are ordinary parenthesised expressions).

### 5.16 Reserved words and identifiers

There is no global reserved-word list inside the expression grammar. An
identifier is special only in these positions:

| Word | Special when | Otherwise |
|---|---|---|
| `true` `false` | always as a full identifier | — |
| `null` | not followed by `.` or `[` | variable `null` |
| `function` | followed by `(` | variable `function` |
| `new` | followed by a component path and `(` (§5.17) | variable `new` |
| `new component` | followed by space or `{` and a valid inline component | — |
| `var` | followed by an identifier | variable `var` |
| `java` `class` `cfml` `cfc` | followed by `:` and a static access | normal identifier (rewind) |
| scope names | first identifier | — (they *are* the scope) |
| `not` | at the start of an operand (prefix), if not followed by letter/`_` | variable `not` only when followed by a letter/`_` (i.e. never usable as a plain variable) |
| other word operators (`and`, `or`, `xor`, `eqv`, `imp`, `mod`, `exp`, `eq`, `is`, `contains`, `gt`, …) | only in operator position | usable as variable names in operand position: `mod = 3; r = mod mod 2;` |

Statement keywords (`if`, `for`, `return`, …) are reserved by the *statement*
parser, not here.

Two different word-boundary checks exist (`Src.java:218-223`, `338-346`):

* **letter boundary** (`and`, `or`, `xor`, `eqv`, `imp`, `mod`, `exp`, `not`):
  the next character must not be a letter or `_` (digits and `$` are allowed
  to follow);
* **variable-character boundary** (all comparison words, `gte`, `lte`, …): the
  next character must not be a letter, digit, `_` or `$`.

### 5.17 `new` and inline components

```cfml
a = new Foo();
b = new com.acme.Service(dsn = "main");
c = new "com.acme.#name#"();
d = new java:java.util.HashMap();
e = new cfc:com.acme.Thing().init();
f = new component { function hi() { return "hi"; } };
g = new component extends="Base" { };
```

`new` (`Expr.java:1690-1731`):

* Recognised only when the *dynamic* head is the bare identifier `new` (a
  data member, not a call: `new(1)` is a call to a function named `new`).
* Then: optional whitespace; optional prefix `java:`, `class:` (Java class)
  or `cfml:`, `cfc:` (component) — written without space before the colon;
  then a component path (dotted `memberName`s with optional comments around
  dots, or any string literal including an interpolated one); optional
  whitespace/comments; then `(` is **required**.
* If the path or the `(` is missing, the parser rewinds to just after `new`
  and `new` is an ordinary variable (so `new Foo` without parentheses ends
  up as an error at `Foo`).
* Arguments follow the normal argument-list rules (named or positional). The
  tree records path, kind (`java`, `cfml` or undefined) and arguments.
* A member chain may follow: `new Foo().init().run()`.
* `createObject("component", "Foo")` / `createObject("java", …)` are ordinary
  built-in calls with no parser special-casing.

Inline component (`Expr.java:1470-1489`):

* `new`, at least one whitespace, `component`, and then the next character is
  a space (including a line break) or `{`. The parser then hands off to the
  component-statement parser starting at `component` (see the script/component
  part of the spec). If that parser decides it is not an inline component
  (e.g. `new component ()`), everything rewinds and `new component(...)` is
  treated as a normal `new` of a component named `component`.
* Inline components take no constructor arguments. Like closures and
  lambdas, they get no member chain at primary level; however the
  assignment-level loop (§5.11, `Expr.java:363-379`) applies immediate calls
  and member chains to the *whole* expression, so
  `new component { … }.foo()` and `function(){ … }()` still work (with the
  low-precedence binding described there).

### 5.18 Array, struct and ordered-struct literals

```cfml
arr   = [1, "two", [3], {k: 4},];         // trailing comma allowed
empty = [];
s     = {a: 1, "b" = 2, 'c': 3, d = x};
nest  = {a.b.c: 1};                        // key path -> nested structs
short = {name, age};                       // shorthand for {name: name, age: age}
ord   = [a: 1, b: 2];                      // ordered struct
ordE  = [:];                               // empty ordered struct; also [=]
dyn   = {"#k#": v};                        // computed key
```

(`Expr.java:1379-1453`, `LiteralArray.java`, `LiteralStruct.java`,
`bytecode/expression/var/NamedArgumentImpl.java:60-95`)

* Elements are parsed exactly like function arguments (§5.11), so keys can be
  written `k: v`, `k = v`, `"k": v`, `"k" = v`; the key part is a full
  expression parsed first.
* A trailing comma before the closing bracket is allowed; empty elements
  (`[1,,2]`, `[,]`) are not.
* `[` followed by optional whitespace and then `:` or `=` and then (after
  optional whitespace) `]` is an empty ordered struct.
* `[…]` whose **first** element is named becomes an **ordered struct**; then
  every element must be named, otherwise error. If the first element is
  positional, any named element is an error.
* `{…}`: every element must be named, except the **shorthand** form: a bare
  unscoped, single-name variable `x` becomes `x: x`. `{a.b}`, `{url.x}`,
  `{f()}`, `{1}` and `{"s"}` are errors.
* Key names: a variable-like key (`a.b.c`) is a *key path* (nested keys); a
  key that came from a string literal is used as-is; `null` as key is the
  string `null`. Key case follows §5.9.
* Literals accept a member chain: `[3,1,2].sort("numeric")`,
  `{a:1}.keyExists("a")`.
* Whitespace, comments and newlines are allowed anywhere between elements.

### 5.19 Newline sensitivity (summary)

Newlines are plain whitespace in the expression grammar **except**:

1. An **immediate call** `(` on a new line does not call the preceding
   expression (§5.11, `Expr.java:367`).
2. The *statement* parser accepts a newline instead of `;` after an
   expression statement (hand-off, `Script.java:2608-2631`).

Therefore, in script:

* `a\n-1` is `a - 1` (binary), not two statements;
* word operators can span lines: `a\nand\nb`;
* `a\n.b` and `a\n[1]` continue the chain;
* `a\n++b` is `a++` then `b`.

### 5.20 Ternary and Elvis

```cfml
label = isAdmin ? "admin" : "user";
name  = user.name ?: "anonymous";
deep  = a ? b : c ? d : e;           // a ? b : (c ? d : e)
```

(`Expr.java:382-427`)

* After the `imp`-level operand, a `?` (not `?.`, which the member chain takes
  first) starts the conditional.
* If the next token after `?` (whitespace/comments allowed) is `:`, it is the
  **Elvis** operator: `left ?: right` — `right` is a full assignment
  expression (so Elvis is right-associative: `a ?: b ?: c`). Evaluates `left`
  safely (undefined/null → `right`).
  * Compile-time shortcut: if `left` is a boolean-typed expression
    (comparison, logical op, boolean literal) or any non-null literal, the
    result is just `left` and `right` is discarded (it is still parsed and
    must be valid).
* Otherwise a ternary: the middle is an assignment expression parsed with
  "inside ternary middle" set (disables function listeners), then `:` is
  required ("invalid conditional operator" otherwise), then the right branch
  is an assignment expression.
* There is **no** `??` null-coalescing operator; `?:` is the idiom.

### 5.21 `#…#` inside expressions

In expression position `#expr#` is just `expr` — the hashes are noise
(`Expr.java:2154-2167`): `len(#arr#)` equals `len(arr)`.

* The inside is a full assignment expression parsed with
  `allowLowerThan = true` (so `>`/`>=` work inside hashes even in a tag:
  `<cfset ok = #a > b#>` is legal).
* Whitespace/comments allowed after the opening and before the closing `#`.
  A missing closing `#` is "invalid construct".
* `##` at primary position is *not* an escape here: it parses as nested
  hashes (`##x##` = `x`).

### 5.22 Where an expression ends (hand-off contract)

The expression parser stops at the first position where the current level
finds no operator it recognises, returning to the caller, which then checks
for its own terminator. It never consumes a terminator it does not understand.
Callers and their terminators:

| Caller | Terminator expected after the expression |
|---|---|
| script expression statement | `;`, or a line break before the next token, or `}`, or the closing tag of the surrounding tag (`Script.java:2608-2631`, `2746-2750`) |
| function args / literals | `,` `)` `]` `}` `:` |
| `#…#` in strings / text | `#` |
| tag attribute (expression transformer) | the next attribute, `>` or `/>` — `>` is not an operator there and `/>` is not division; `</` is not less-than |
| `case` in `switch` | `:` (listener disabled) (`Script.java:516-528`) |
| ternary middle | `:` (listener disabled) |

Unquoted tag attribute values with the "unquoted as string" setting
(`Expr.java:2174-2200`, `CFMLExpr.java:29-40`): if the value starts with a
quote it is a string literal; if it starts with `#` it is a `#…#` expression;
otherwise characters are taken literally up to a space, `>` or `/>`; a `"`,
`'` or `#` inside is an error; the words `true`/`false` (any case) become
booleans, anything else a string.

Attributes that do not accept runtime expressions use the *simple*
transformer (`SimpleExpr.java:45-140`, selected at `Tag.java:1377-1392`):
quoted value read raw, with doubled quotes as escapes, except that between a
pair of `#` characters the quote character does not end the string; the `#`
characters are kept in the value. Unquoted values follow the same simple-word
rule as above. In AST mode Lucee parses such attributes with the full
expression transformer instead (`Tag.java:1380-1384`).

Tag body text (`Tag.java:604-640`): `##` is a literal `#`; a single `#`
starts an expression parsed with the *transform* entry (`allowLowerThan`
false, so `>` ends it), which must be followed by `#`.

---

## 6. String literals and interpolation in detail

Source: `Expr.java:1119-1205`.

### 6.1 Reading rules

```
string   = dq { dqChar | '""' | "##" | interp } dq
         | sq { sqChar | "''" | "##" | interp } sq ;
interp   = "#" WS? assignment WS? "#" ;
```

Step by step, after the opening quote `Q`:

1. `#` followed by `#` → a literal `#`.
2. `#` followed by anything else → interpolation: skip whitespace/comments,
   parse one **assignment expression**, skip whitespace/comments, then require
   `#` (error "closing `#` not found" otherwise).
3. `Q` followed by `Q` → a literal `Q`.
4. `Q` alone → end of string.
5. Any other character (including the *other* quote, backslash, newline,
   `<`, `>`) → literal, copied from the original text (case preserved).
6. End of input before the closing quote → error "closing quote not found".

### 6.2 Nesting

Because interpolation calls the full expression parser recursively, anything
an expression may contain is allowed inside `#…#`, **including strings using
the same quote character**, function calls, struct/array literals, closures
and further interpolated strings:

```cfml
msg  = "Hello #ucase("world")#!";
msg2 = 'It''s #fmt('x', "y")#';
deep = "a #"b #c# d"# e";
math = "Total: #a + b * 2#";
eg   = "#x = 5#";            // assignment inside interpolation is legal
```

Inside string interpolation the `allowLowerThan` flag is **inherited**, not
forced on: in script, `"#a > b#"` works; inside a *tag attribute*
`"#a > b#"` fails (the `>` is not an operator there and the closing `#` is
not found). Use `gt` in tags.

### 6.3 Tree shape

* No interpolation → one string literal (also records which quote was used).
* Interpolation → left-folded chain of *interpolation-concatenation* nodes
  over the literal pieces and expressions, in source order. Empty literal
  pieces are omitted.
* A string consisting of exactly one interpolation and nothing else
  (`"#x#"`) yields the inner expression itself (marked as "from hash" if it is
  a variable) — not a string conversion. This matters for dynamic names:
  `{"#k#": v}` uses the value of `k` as key, and `"#x#" = 1` is a dynamic
  assignment to the name held in `x`.
* Positions of literal pieces (quirk): each piece's start is the start of the
  whole string, and its end is the cursor position when the piece was
  flushed. A new parser should record precise per-piece ranges.
* After the closing quote, trailing whitespace/comments are skipped and a
  member chain may follow (`"a,b".listLen()`).

### 6.4 No other escapes

`"\n"` is backslash + `n`. `"\""` ends the string after the backslash and
then fails. Unicode escapes do not exist. Line breaks inside the quotes are
part of the value (CR LF preserved).

---

## 7. Errors and positions

### 7.1 Positions

(`Src.java:805-900`)

* A position is (line, column, absolute offset). Lines are 1-based. Line
  breaks are LF, CR or CR LF.
* Column quirk: for the **first line**, the column reported in node positions
  is the 0-based offset, while on later lines it is 1-based (offset minus the
  index of the preceding line break). A separate column helper reports
  1-based on line 1. A new implementation should use consistent 0-based
  (LSP) offsets internally and convert for Lucee-compatible messages.
* Error positions are wherever the cursor was when the error was detected —
  often *after* the construct (e.g. the bad-assignment error is reported after
  the right-hand side; arity errors after the closing `)`).
* Node ranges: variables end after their last member; calls end after `)`
  (`Expr.java:1548`, `1624`); postfix `++` ends two characters after the
  operand.

### 7.2 Error conditions (paraphrased; not Lucee's exact wording)

| Condition | Where |
|---|---|
| no primary matches at current position ("invalid construct") | `Expr.java:1099` |
| missing `)` of a parenthesised expression | `Expr.java:1322` |
| missing `]` after bracket member access | `Expr.java:1562` |
| missing identifier after `.` / `?.` | `Expr.java:1572` |
| missing `)` of a call (names the function if known) | `Expr.java:2135-2140` |
| missing closing bracket of array/struct literal | `Expr.java:1429` |
| ternary without `:` | `Expr.java:419` |
| invalid left-hand side of `=` | `Expr.java:359` |
| `::` after a non-variable, or component path not followed by `::` | `Expr.java:1654`, `1662` |
| unterminated string / missing `#` in interpolation | `Expr.java:1146`, `1182` |
| missing closing `#` of `#…#` | `Expr.java:2163-2164` |
| unterminated `/* */` or `<!--- --->` | `Expr.java:2249`, `Tag.java:557` |
| built-in called with too many / too few arguments | `Expr.java:2026-2046` |
| literal or assignment used as a function listener | `Expr.java:2073-2083` |
| struct literal element not named and not a valid shorthand | `LiteralStruct.java` |
| array literal mixing named and positional elements | `LiteralArray.java` |
| unquoted simple attribute containing `"`, `'` or `#` | `Expr.java:2182-2184`, `SimpleExpr.java:128-130` |
| (compile time, not parse) mixing named and positional call arguments | `VariableImpl.java:1053-1064`, `Call.java:66-68` |
| (statement level) expression not followed by `;`/newline | `Script.java:2627-2628` |

All parse errors abort the whole file (no recovery). For an LSP, the new
parser should recover (skip to `;`, newline, `}` or the closing bracket) but
report the same first error at the same place.

### 7.3 Silent acceptances to turn into diagnostics

These are accepted by Lucee without error but are almost certainly mistakes;
keep them parseable for compatibility and flag them:

* `5++`, `-a++`, `f()--` — postfix on a non-variable is dropped (§5.5).
* `++5` → `5 + 1`.
* `x = .;` → `0.0`.
* Elvis with a boolean or literal left side discards the right side.
* `prefix & "x" = v` → dynamic-name assignment (§5.12).
* `<cfset a = b // note>` — comment eats the tag end.

---

## 8. Open questions

Probes below were run with `pnpm run lucee:probe "<code>" --mode tag|script` (Lucee 7.1.2.195, `astFromString`), on 2027-01-01.

* **Q1 Number precision.** **Answered for the tree.** The number node keeps `raw` (normalised) and a numeric
  `value`: `12345678901` is `raw:"12345678901"`, `1e3` is `raw:"1e3"`, `value:1000`, `5.` is `raw:"5.0"`, `.5` is
  `raw:"0.5"`. `0x1F` and `1_000` are errors. The parser keeps the source text in its own range as well.
* **Q2 `thread` scope constant.** **Answered.** `x = thread.name;` gives `MemberExpression` with object
  `Identifier CLUSTER`. The parser can treat `thread` as an ordinary scope name.
* **Q3 Key paths with scopes.** **Answered.** `{url.x: 1}` has a `Property` whose `key` is a `MemberExpression`
  (`URL` then `X`), and `f(url.x = 1)` a `NamedArgument` whose `name` is the same member chain. `{a.b: 1}` is the
  same shape, so the whole dotted path is the key.
* **Q4 Dialect.** **Answered:** one dialect, see 01 §8 item 10.
* **Q5 `?.` with whitespace.** **Answered: Lucee fails.** `x = a ? .5 : 1;`, `x = a ?.5 : 1;` and `x = a ? .b : 1;`
  all fail with "Missing [;] or [line feed] after expression". `x = a ? 0.5 : .5;` and `x = a ? 1 : .5;` parse (the
  dot is fine in the *else* part). `a?.b` gives `MemberExpression` with `optional:true`. Because Lucee never runs
  `a ? .5 : 1`, the parser may read it as a ternary. Decision: prefer the ternary when `?` is followed by whitespace
  and a digit, and never report it.
* **Q6 Call-precedence quirk.** **Answered: reproduced in Lucee.** `x = 1 + f()(2);` gives a `CallExpression` whose
  `callee` is the `BinaryExpression` `1 + f()`. The recommended deviation (parse as `1 + (f()(2))`) stays: no real
  code depends on it.
* **Q7 `var` outside functions.** **Answered: accepted at parse time.** `var x = 1;` at page level (script mode, and
  inside `<cfscript>` in tag mode, and `<cfset var x = 1>`) gives an `AssignmentExpression` with
  `declaration:"var"` whose left is `LOCAL.X` with `origin:"var"`. The parser never reports `var` outside a function.
* **Q8 Closure body.** **Answered.** See 02 §8: `function() return 1;` is an error, and `function() x=1;` reads
  `x=1` as an attribute. A closure body is always a `{ }` block.
* **Q9 Non-ASCII identifiers.** **Answered.** `é = 1;` fails ("Syntax Error, Invalid Construct"). `€ = 1; £ = 2;
  $a = 3; _b = 4; a1 = 5;` all parse, and the names are upper-cased (`$A`, `_B`). The parser accepts what Lucee
  accepts and never reports a non-ASCII letter as more than an unknown character.

Other behaviour found while probing:

* `<`, `>`, `<>`, `!=`, `==`, `mod`, `%`, `^` and `\` map to `LT`, `GT`, `NEQ`, `NEQ`, `EQ`, `MODULUS`, `MODULUS`,
  `EXPONENT`, `INTDIV`. A unary `!`/`not` is `UnaryExpression NOT` over a `CastExpression boolean`, `-b` is `NEGATE`
  over a `CastExpression number`.
* `x++` and `++y` are `UpdateExpression` with `prefix` false and true.
* `x = a == !b;` and `x = - -5;` fail ("Invalid Construct"): `!` is not accepted as the operand of a comparison,
  and a sign takes a primary, not another sign.
* `a\n++b;` fails with "Missing [;] or [line feed]": the `++` is read as a postfix on `a`.
* A function listener `loadData() : function(r){};` parses; the AST dump drops the listener. `x = {a: f() : g};`
  parses (the listener `g` is dropped too), and `x = [f(): 1];` fails with "Number [1] cannot be used as
  listeners".
* `x = y ?. z;` is a `MemberExpression` with `optional:true` (whitespace between `?.` and the name is fine).
* `x = new Foo\n();` is `NewExpression`: a line break before the `(` of `new` is fine.
