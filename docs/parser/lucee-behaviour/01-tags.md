# 01 — Tag-level / template parsing (behavioural specification)

Clean-room behavioural description of how Lucee (checkout at commit 9276b44, core version
7.0.0.211-BETA per `core/pom.xml:85`) turns a CFML *template* (tag syntax) into a tree. It is
written from reading the sources. It contains no Lucee code, and it states every rule in its own
words. Citations (`File.java:line`) are for reviewers only. Paths are relative to
`core/src/main/java/` unless stated otherwise.

Main sources:

| Short name | Path |
|---|---|
| `CFMLTransformer` | `lucee/transformer/cfml/tag/CFMLTransformer.java` |
| `SourceCode` | `lucee/transformer/util/SourceCode.java` |
| `PageSourceCode` | `lucee/transformer/util/PageSourceCode.java` |
| `Position` | `lucee/transformer/Position.java` |
| `Data` | `lucee/transformer/cfml/Data.java` |
| `TagLib`, `TagLibTag`, `TagLibTagAttr`, `TagLibFactory`, `CustomTagLib` | `lucee/transformer/library/tag/*.java` |
| `EvaluatorPool`, evaluators | `lucee/transformer/cfml/evaluator/**` |
| attribute evaluators | `lucee/transformer/cfml/attributes/impl/*.java` |
| expression hand-off | `lucee/transformer/cfml/expression/{CFMLExprTransformer,SimpleExprTransformer,AbstrCFMLExprTransformer}.java` |
| TLD | `resource/tld/core-base.tld` |

Conventions in this document:

* "cursor" means the single read position in the source text. The Lucee parser is a hand-written
  recursive-descent parser over a character array with unlimited backtracking (`setPos`). It has
  no separate lexer.
* "TL" means a *tag library* (one TLD, or a library created at runtime). "TLT" means a *tag
  definition* inside a TL.
* EBNF: `{x}` means zero or more, `[x]` means optional, `|` means alternation, `"…"` is a literal
  matched case-insensitively unless stated otherwise, and `(* … *)` is a comment.

---

## 1. Overview

### 1.1 Pipeline

1. **Source loading and file-kind detection** (`CFMLTransformer.java:151-310`). The file is read
   with the configured template charset. Depending on the extension, the text may be *wrapped* in
   a synthetic `<cfscript> … \n</cfscript>` so that the same tag parser can handle pure-script
   files (§4.16).
2. **Tag-level parse** (`transform(Data, Body)`, `CFMLTransformer.java:450-491`). The template is
   a sequence of *body items*: comments, tags, literal text and `#expr#` output. Tags nest. The
   tag library decides what every tag looks like.
3. **Per-tag hooks while parsing.** After its attributes are read, a tag may run an *attribute
   evaluator*, which can change how its body is parsed. When the tag is complete, a tag may run the
   *execute* phase of its evaluator, which can change parser state for the rest of the file
   (`cfimport`), restart the parse (`cfprocessingdirective`) or rewrite attributes (`cfloop`
   label).
4. **Post-pass.** After the whole file is parsed, the *evaluate* phase of every tag that has an
   evaluator runs in document order (`EvaluatorPool.run`, `EvaluatorPool.java`). This is where
   most context checks (for example, cfelse must be inside cfif) and tree rewrites happen.
5. The first error ends the parse. **Lucee never recovers.** Every syntax or context problem
   raises a single template exception, and the parse stops (§7).

### 1.2 State carried through the parse (`Data.java:33-70`)

| Field | Meaning for the tag parser |
|---|---|
| `srcCode` | the cursor / source (§2.1) |
| `tlibs[2][]` | tag libraries: index 0 holds the *global* libraries (config-level, core `cf` first); index 1 holds *page* libraries added by `cfimport` during this parse. The page list is reset per file (`CFMLTransformer.java:423-428`) |
| `parseExpression` | boolean: whether `#…#` in literal text is live. Starts **false** at file level |
| `transformer` | which expression parser handles `#…#` in text |
| `settings.dotNotationUpper` | from the mapping/config, can be overridden by `cfprocessingdirective preserveCase` |
| `settings.handleUnQuotedAttrValueAsString` | config flag, see §4.5 |
| `ep` | evaluator pool (post-pass queue) |
| `ast` | "AST mode" flag (a tooling mode, not normal compilation, §4.19) |
| `hasWriteLog/hasUpper/hasCharset` | set when a processing directive already forced a restart (§4.15) |
| `done` (on the transformer) | only used for "code islands" inside script (§4.17) |

---

## 2. Lexical rules

### 2.1 Character model (`SourceCode.java:57-96`)

* The source is held twice: as the original text and as a **normalised lower-case shadow**. In the
  shadow:
  * `\n`, `\r` and `\t` become a plain space,
  * every other character is lower-cased (Java `Character.toLowerCase`, so the lowering is Unicode
    aware).
* **All matching is done against the shadow.** This has two effects:
  * every keyword, tag name, namespace and operator match is case-insensitive;
  * "whitespace" means exactly space, tab, CR or LF. Form feed, NBSP and other Unicode spaces are
    **not** whitespace. (The `CFMLTransformer` header comment claims `\f` is whitespace, but the
    code never treats it as such.)
* Values are always read from the original text, so case is preserved in literal text, attribute
  values and tag names as they are stored.
* "skip whitespace" (`removeSpace`, `SourceCode.java` ≈ line 470) advances over any run of the
  four whitespace characters.

### 2.2 Lines and positions (`SourceCode.java:62-93`, `getPosition` ≈ 560-610, `Position.java`)

* Line breaks are LF, CR, or the pair CR LF (counted once). A line-end table records the offset of
  the terminating character: for CR LF that is the LF.
* Lines are 1-based. An offset belongs to the first line whose terminator offset is at or after
  it. This means a newline character belongs to the line it ends.
* A `Position` has four fields: `line`, `column`, `pos` (0-based character offset into the parsed
  text) and `offset` (see below).
* **Column quirk.** On line 1 the column is the offset itself, so it is 0-based. On every other
  line the column is `pos − offsetOfPreviousLineTerminator`, so it is 1-based. A separate
  `getColumn()` helper returns a 1-based column on all lines. A new implementation should pick one
  convention (for LSP, 0-based UTF-16 columns) and not copy this quirk.
* `offset` (`sourceOffset`) is non-zero only when the text was wrapped in a synthetic
  `<cfscript>` (§4.16). It equals the length of the prefix that was added (10 for `<cfscript>`).
  Display helpers subtract it from `pos`, and from `column` on line 1 only (`Position.java`
  `displayPosition`/`displayColumn`).
* Offsets are Java `char` indices (UTF-16 code units).

### 2.3 Token classes used by the tag parser

| Class | Rule |
|---|---|
| whitespace `WS` | one of: space, tab, CR, LF (§2.1) |
| identifier (tag or attribute name) | first character `a-z` (any case) or `_`; then any of `a-z`, `0-9`, `_`, `-`, and `:` (the colon is allowed in both tag names and attribute names by every caller in `CFMLTransformer`) (`CFMLTransformer.java:1436-1451`). Only ASCII letters qualify, after lower-casing. `$` is **not** allowed here (it is allowed in script identifiers) |
| CFML comment | `<!---` … `--->`, nestable (§4.1) |
| namespace prefix | the lower-cased `namespace + separator` of some TL. For the core TL this is `cf` (separator is empty, `core-base.tld:11-12`) |

### 2.4 Lexical modes

The tag parser switches between these modes:

1. **Template text mode, hashes off** (`parseExpression == false`). Text runs up to the next `<`.
   `#` is an ordinary character, and `##` stays two characters (`CFMLTransformer.java:675-721`).
2. **Template text mode, hashes on** (`parseExpression == true`). `#expr#` is output; `##` is a
   literal `#` (`CFMLTransformer.java:604-673`).
3. **Inside a start tag.** Attribute syntax, handed to the expression parser for values.
4. **Tag-dependent body.** The whole body goes to another parser (for core, only `cfscript`, which
   goes to the script parser) until the matching end tag.
5. **Code island** (template parsing nested inside script, delimited by three backticks), §4.17.

---

## 3. Grammar (own notation)

This is the *effective* grammar that the tag library drives. The TL-dependent choices appear as
guards written in `⟨…⟩`.

```
template        = body EOF ;

body            = { [cfml-comment] body-item } ;          (* stops before any "</" *)
body-item       = tag                                      (* if "<" starts a known tag *)
                | literal ;

cfml-comment    = "<!---" { cfml-comment | ANY-except-"--->" } "--->" { cfml-comment } ;

literal         = ⟨hashes off⟩ text-run-until-"<"
                | ⟨hashes on⟩  { text-char | "##" | "#" expression "#" } ;
                                                           (* a literal always consumes at
                                                              least one char, even if it is "<" *)

tag             = "<" ns tag-name ws-or-comment attributes tag-close ;
ns              = ⟨the namespace+separator of a TL; page TLs are tried first⟩ ;
tag-name        = identifier ;                             (* resolved: exact name, else the
                                                              longest "appendix" prefix *)
ws-or-comment   = [WS] [cfml-comment [WS]] ;

attributes      = ⟨attribute-type = noname⟩ noname-value
                | { WS-opt attribute } ;                   (* stops at "/" or ">" *)
attribute       = ( attr-name [c] [ "=" [c] attr-value ] [c] )
                | ⟨tag has a "default" attribute, not used yet⟩ attr-value ;
attr-name       = identifier ;
attr-value      = ⟨rtexprvalue⟩ expression-value
                | ⟨not rtexprvalue⟩ raw-value ;
noname-value    = expression? ;                            (* may be empty, §4.6 *)
c               = ws-or-comment ;

tag-close       = "/" [WS] ">"                             (* no body *)
                | ">" [ ⟨body-content ≠ empty⟩ tag-body ] ;

tag-body        = ⟨tagdependent⟩ foreign-body end-tag
                | ⟨must⟩  body end-tag
                | ⟨free⟩  body [end-tag] ;                 (* "free": end tag optional,
                                                              see §4.9 *)
end-tag         = "</" ns tag-name [WS] ">" ;              (* same ns and same name as the
                                                              start tag *)
```

Root loop (`CFMLTransformer.java:450-477`): parse `body`. If the cursor is not at EOF, it must be
at `</`:

* If no namespace follows, emit the two characters `</` as text and continue.
* If a namespace follows, read the identifier. If that TL ignores unknown tags and the name is
  unknown, go back and emit `</` as text. Otherwise it is an **error** (an end tag with no matching
  start tag).

---

## 4. Per-construct rules

### 4.1 CFML comments (`CFMLTransformer.java:538-572`)

* Opener `<!---`, closer `--->`. A depth counter makes them **nest**: each inner `<!---` needs its
  own `--->`.
* If EOF comes while the depth is above 0, it is an error: the comment is not terminated. The
  error position is reset to just after the opening `<!---`.
* When a comment closes, the parser immediately tries another comment at the cursor. This means
  directly adjacent comments (`<!---a---><!---b--->`) are consumed together, but a comment after
  whitespace is not.
* Comments produce **no node**. They vanish, and surrounding text is not merged across them: two
  separate text nodes result.
* The parser looks for a comment at these places: at the start of every body item; between the
  tag name and the attributes; around `=`; after each attribute value
  (`CFMLTransformer.java:821,1266,1270,1286`). Inside attribute *expressions*, the expression
  parser also accepts `//` line comments, `/* */` block comments and `<!--- --->`
  (`AbstrCFMLExprTransformer.java:2210-2270`). That includes a comment after the expression, before the
  tag's `>`: probed on Lucee 7.1.2.195, `<cfset local.foo = function(){return true;} /* c */ >`
  compiles.

```cfml
<!--- outer <!--- inner ---> still comment --->
<cfmail to="a@b.c" <!--- who ---> from="x@y.z" subject="hi"></cfmail>
```

* HTML comments `<!-- -->` are **not** special. A CFML tag inside one is still parsed and run:

```cfml
<!-- <cfset secret = 1> -->   <!--- cfset executes; the "<!-- " and " -->" are text --->
```

* Trap: because expression comments are active in tag attributes,
  `<cfset x = a // note>` makes `// note>` a line comment. It swallows the `>` and everything to
  the end of the line.

### 4.2 Literal text

**Hashes off** (`CFMLTransformer.java:675-721`): starting at the cursor, the literal takes one
character unconditionally (usually the `<` that did not start a tag), then everything up to, but
not including, the next `<`, or to EOF. It becomes one text node. Its start and end positions
cover the raw slice.

**Hashes on** (`CFMLTransformer.java:604-673`): the parser scans character by character:

* `##` appends a single `#` to the pending text.
* A single `#` does the following:
  1. flush the pending text as a text node;
  2. call the current expression transformer on what follows (`data.transformer`, the TL's
     expression parser, §4.3);
  3. emit an *output* node for the expression;
  4. require the current character to be `#`, else it is an **error** (the terminating `#` is
     missing);
  5. consume that `#`.
* `<` ends the literal, unless it is the literal's first character.
* Any other character is appended to the pending text.

The text node keeps the raw source slice (with `##` still doubled) and the decoded value (single
`#`) (`printBareText`, `CFMLTransformer.java:728-732`).

```cfml
<cfoutput>Price: ###price#</cfoutput>   <!--- text "Price: #", then output(price) --->
Outside: ##notOutput#                   <!--- hashes off: text kept verbatim, "##notOutput#" --->
```

### 4.3 `#…#` expressions in text

* The expression inside `#…#` is parsed with the full CFML expression grammar, starting at the
  *assignment* level, so `#x = 5#` is accepted. Leading comments and whitespace are skipped
  (`CFMLExprTransformer.java` `transform`).
* **Whitespace, line breaks and comments are allowed before the closing `#` too.** Probed on
  Lucee 7.1.2.195: `<cfoutput>#a ? b : ( c ) #</cfoutput>` and `#f(1)` followed by a line break,
  spaces and `#` both compile.
* **In this context the `>` character is not an operator.** The transformer turns "allow `>` as
  greater-than" off while it parses. An expression therefore stops at `>`, and
  `<cfoutput>#a > b#</cfoutput>` fails with the missing-`#` error. Use `GT`.
  (Nested `#…#` inside strings or expressions turn it back on, `AbstrCFMLExprTransformer.java:2155-2161`.)
* `<` **is** an operator (less-than, `<=`, `<>`), except when it is directly followed by `/`
  (`AbstrCFMLExprTransformer.java:603-622`).
* The expression parser itself is specified separately (02-expressions).

### 4.4 Tag recognition and name resolution (`CFMLTransformer.java:745-820`, `1057-1084`)

When `body` sees `<` not followed by `/`, it tries `tag`:

1. Skip the `<`. **Namespace match:** try the page TLs first, in the order they were added, then
   the global TLs in configuration order. The first TL whose lower-cased `namespace+separator`
   matches the following characters wins. There is no longest-match rule (a TODO comment at
   `CFMLTransformer.java:1032` admits this). The match is case-insensitive.
   * No match: rewind to `<`; it is literal text.
2. **Read the tag name** as an identifier (§2.3), without throwing. If there is no identifier
   (`<cf>`, `<cf1>`, `<cf >`), rewind to `<`; it is literal text.
3. **Resolve** the lower-cased name in the TL:
   1. exact tag name;
   2. otherwise an *appendix tag*: of all tags flagged `appendix`, choose the one with the
      **longest** name that is a prefix of the name (`TagLib.java:170-180`). The rest of the
      written name, in its original case, becomes the tag's *appendix*. The tag's full name is
      the TLT full name plus the appendix;
   3. otherwise, in AST mode only, a synthetic "unknown tag" definition: mixed attributes, free
      body, hashes off (`TagLib.java:450-470`);
   4. otherwise, if the TL has `ignore-unknow-tags` true, rewind to `<` and treat it as text;
   5. otherwise it is an **error**: undefined tag. The core `cf` library does *not* ignore unknown
      tags (`core-base.tld:13`), so any `<cfxyz` text in HTML is a hard error.
4. If the TLT status is `unimplemented`, it is an **error** (core: `cfdiv`, `cfntauthenticate`).
   `deprecated` and `hidden` are parsed normally.
5. Create the tag node. Its class comes from `ttt-class`; a generic node is used if there is none
   (`TagLibTag.java` `getTag`). **Attach it to the parent body immediately**, before the
   attributes are parsed, so evaluators can walk up through parents.
6. Skip whitespace and comments. If the TLT has an evaluator (`tte-class`), queue it for the
   post-pass now. The cursor position it records is the one used for post-pass error locations
   (`EvaluatorPool.java` `TagData`).

Custom-tag prefixes that come from the core TL's appendix tags (`core-base.tld`, tags named `_`
and `x_`):

| Written | Resolves to | Appendix | Full name |
|---|---|---|---|
| `<cf_myTag a=1>` | TLT `_` (free body, dynamic attributes, valueless attributes default to `true`) | `myTag` | `cf_myTag` |
| `<cfx_thing>` | TLT `x_` (empty body, dynamic attributes) | `thing` | `cfx_thing` |
| `<cf_>` | exact TLT `_` | none | `cf_` |

Imported prefixes (`<cfimport prefix="p" taglib="…">`) are covered in §4.14.

### 4.5 Attributes: general (`CFMLTransformer.java:1107-1184`, `1244-1425`)

The TLT's `attribute-type` controls attribute parsing:

| TLD value | Internal | Attribute names | Unknown name |
|---|---|---|---|
| `fixed` / `fix` (default when absent) | FIXED | identifiers, checked against the TLT | **error**: attribute not allowed. The detail lists the valid names, sorted |
| `mixed` | MIXED | identifiers | accepted as a *dynamic* attribute |
| `dynamic` (and the deprecated `fulldynamic`) | DYNAMIC | identifiers, not checked | every attribute is dynamic |
| `noname` | NONAME | none: the "attribute" is one expression (§4.6) | n/a |

Loop for named attributes: skip whitespace. If the character is `/` or `>`, stop. Otherwise read
one attribute:

1. **Name.** Read an identifier. It throws if missing, unless the tag has an unused *default*
   attribute; see step 5. Lower-case it.
   * **Duplicate check:** if this lower-cased spelling was already seen on this tag, it is an
     **error** (the same attribute is used twice). The check uses the spelling as written, not the
     name after alias resolution, so `name=` together with its alias `variable=` is not reported
     here.
   * `attributecollection` (any case): always accepted, typed `struct`, always a live expression.
     It is flagged dynamic unless the TLT itself defines an attribute with that name.
   * FIXED or MIXED with a known name or alias: the attribute is renamed to its canonical name.
     It takes the declared `type` and `rtexprvalue`. Alias lookup is case-insensitive.
2. Skip whitespace and comments.
3. **Value.** If the next character is `=`, skip whitespace and comments and read a value (below).
   If there is no `=`, the attribute is **valueless**. Its value is then taken from the
   attribute's `undefined-value`, else the tag's `att-undefined-value`/`att-default-value`, else
   boolean `true`, and is cast to the declared type. The prefixes `boolean:` and `number:` in
   those TLD strings choose the literal type (`TagLibTag.java` `toUndefinedValue`).
4. Skip whitespace and comments.
5. **Default attribute.** If the tag has an attribute flagged `<default>true</default>` and no
   identifier is found, the value that follows is assigned to that attribute without a name or
   `=`. This is allowed only once per tag. After that, a missing identifier is an error
   (`CFMLTransformer.java:1256-1264`). In core this applies to `cfflush` (`throwOnError`),
   `cfhtmlhead` (`force`), `cflog` (`application`) and `cfluceeai` (`throwOnError`).

**Value parsing** (`attributeValue`, `CFMLTransformer.java:1376-1425`):

* If the attribute has `rtexprvalue` true (the default when the TLD omits it,
  `TagLibTagAttr.java:58`), or in AST mode, the TL's expression transformer is used:
  * When `handleUnQuotedAttrValueAsString` is on (config; believed to default to on, see §8), the
    value is read in "as string" mode (`AbstrCFMLExprTransformer.java:238-256`,
    `CFMLExprTransformer.java`). Exactly one of these is taken:
    * a quoted string `"…"` or `'…'`, with `#expr#` interpolation inside, the quote doubled to
      escape it (`""`), and `##` for a literal `#`. **Nothing after the closing quote belongs to
      the value**, so `a="x"b="y"` is two attributes;
    * `#expr#`, a bare hash expression;
    * an unquoted run of characters up to whitespace, `>` or `/>`. It is an **error** if the run
      contains `"`, `'` or `#`. The run `true` or `false` (any case) becomes a boolean literal;
      anything else becomes a string literal (so `a=1` is the *string* "1", cast later).
  * When the flag is off, the value is a full expression (`a=1+2`, `a="x" & y`).
* If the attribute has `rtexprvalue` false, a "simple" reader is used
  (`SimpleExprTransformer.java`):
  * a quoted string with **no** interpolation: `#` only toggles a flag, so a quote inside `#…#`
    does not end the string. The `#` characters are kept in the value; doubled quotes escape;
  * or an unquoted run up to whitespace, `>` or `/>`, where `"`, `'` and `#` are errors, and
    `true`/`false` become booleans.

  In core only `cfloop condition` and `cflocation abort` are declared like this. `cfloop`'s
  evaluator later parses the condition string as an expression (§6).
* Finally the value is wrapped in a cast to the declared attribute type, if there is one. A parser
  for tooling can just record the declared type.

**After the loop** (`CFMLTransformer.java:1127-1170`):

* For every TLT attribute with a `default-value` that was not given, add an attribute holding that
  string literal and flag it as *defaulted*. Examples: `cfdirectory action="list"`,
  `cfthread action="run"`.
* If `attributecollection` was **not** used:
  * fewer attributes than `attribute-min` is an **error**;
  * more than a non-zero `attribute-max` is an **error**;
  * for FIXED or MIXED, a required attribute with no default that was not given is an **error**.
* If `attributecollection` was used, those checks are skipped. Missing required attributes are
  recorded on the node for the runtime to check.
* **Fallback to noname:** if *any* error happens while named attributes are parsed, and the TLT has
  an attribute flagged `<noname>true</noname>`, the cursor is rewound to the start of the
  attributes and parsed again as a noname value for that attribute (§4.6). In core only
  `cfwhile condition` has this flag, which is why both forms work:

```cfml
<cfwhile condition="i LT 10"> … </cfwhile>
<cfwhile i LT 10> … </cfwhile>
```

Reviewer note: the required-attribute check compares aliases against the canonical name instead of
the name that was written (`CFMLTransformer.java:1186-1204`). As the code is written, a required
attribute supplied only through an alias (for example `cfdbinfo variable=` for the required
`name`) seems to fail the required check. See §8.

### 4.6 Noname tags: cfset, cfif, cfelseif, cfreturn, cfbreak, cfcontinue (`CFMLTransformer.java:1206-1231`)

* The "attribute" is the TLT's single noname attribute if it has one, else its first declared
  attribute. If the TLT declares no attributes, a pseudo-attribute named `noname` of type `any` is
  used.

  | Tag | Attribute name and type |
  |---|---|
  | set | `noname` / any |
  | if, elseif | `condition` / boolean |
  | return | `expr` / any |
  | break, continue | `label` / string |
  | while (fallback only) | `condition` / boolean |

* The value is one full expression, starting at assignment level, with `>` not an operator (see
  §4.3). It ends where the expression grammar ends, typically at `>` or `/>`. `/` is division
  unless `/>` follows, with optional whitespace between them
  (`AbstrCFMLExprTransformer.java:858`).
* **Empty value:** if the expression parser fails *without consuming any input*, the value
  becomes null, as in `<cfreturn>`, `<cfbreak>` and `<cfset>`. If it failed after consuming input,
  the error is re-raised.
* For string-typed noname attributes, such as the break/continue label, a null value means the
  attribute is **omitted**, not added as null.

```cfml
<cfset x = 1 />                 <!--- expr "x = 1", closed with "/>" --->
<cfif a > b>                    <!--- condition "a"; tag closes at ">"; " b>" is body text --->
<cfif a GT b> … </cfif>         <!--- correct --->
<cfif a < b> … </cfif>          <!--- "<" works as less-than --->
<cfbreak outer>                 <!--- label "outer" (a variable expression, turned into a name later) --->
```

### 4.7 Closing the start tag (`CFMLTransformer.java:846-856`)

After the attributes (and any attribute evaluator), one of these must follow:

* `>`: the tag has a body if the TLT's body-content is not `empty`.
* `/` then optional whitespace then `>`: the tag has no body. If the TLT allows a body, an
  **empty body** object is attached anyway, so `<cfoutput/>` has an empty body and
  `<cfset …/>` has none.
* Anything else is an **error**: the tag is not closed.

Self-closing never makes a parse error, even for `must` tags: `<cfif x/>` is accepted here, and
any problem shows up later.

### 4.8 Body content (`TagLibTag.java` `setBodyContent`)

| TLD `body-content` | has body | end tag required | tag-dependent | "free" |
|---|---|---|---|---|
| `empty` | no | — | no | no |
| `free` | yes | **no** | no | yes |
| `must` | yes | yes | no | no |
| `tagdependent` (any case) | yes | yes | yes | no |
| absent | yes | no | no | yes (field defaults) |

`body-rtexprvalue` true makes the body **turn hashes on** (§4.11).

### 4.9 Normal bodies and end-tag matching (`CFMLTransformer.java:906-996`)

For a tag with a body that is not tag-dependent, opened with `>`:

1. If the TLT parses its body (`body-rtexprvalue` true, possibly changed by an attribute
   evaluator), turn hashes on for the body. Hashes are **never turned off** by an inner tag: the
   flag is only ever set to true, and the previous value is restored when the tag finishes
   (`CFMLTransformer.java:912,1004-1007`).
2. Loop:
   1. Parse `body` into a new body node. It returns at EOF or at any `</`.
   2. **At EOF** (or at the end of a code island):
      * if the end tag is required (`must`/`tagdependent`), it is an **error**: no matching end
        tag. The position is reset to the start tag's `<`;
      * if the body is `free`, **move all parsed body statements to the parent** so they follow
        the tag as siblings. The tag keeps no body. Run its execute-phase evaluator and stop.
   3. Consume `</`. **Probe (Lucee 7.1.2.195):** no whitespace is allowed between `<` and `/`, nor
      between `/` and the name: `<cfif x>a< /cfif>` and `<cfif x>a</ cfif>` both fail with "no
      matching end tag found for tag [cfif]" (the body parser stops only at `</` directly followed
      by the name, so such text is literal).
   4. Match a namespace after `</`:
      * **No TL matches** (for example `</div>`): emit `</` as text **into this tag's body** and
        go back to step 2.1.
      * **Same TL as the start tag:** read the name (an error if it is not an identifier) and skip
        whitespace. If it equals the start tag's lower-cased resolved name (including the
        appendix), then `>` must follow, else it is an **error** (the end tag is not closed).
        **The tag is done.**
      * **Mismatch** (another name, or another TL):
        * If the end tag is **required**:
          * If the end-tag name resolves to a TLT whose body-content is `empty`, it is an
            **error**: that tag cannot have an end tag.
          * Else, if the end tag's TL ignores unknown tags and the name is unknown there, rewind
            to just after `</`, emit `</` as text and continue the loop.
          * Else it is an **error**: start and end tags do not match. The position is reset to
            the start tag, and the message names the line of the wrong closing tag.
        * If the body is **free**: *implicit close*. Move all parsed body statements to the
          parent, rewind to just before `</` and return. The enclosing construct then handles
          that end tag. (Known TLT with an `empty` body is not checked here.)
3. Attach the body.

This is what "free body" means: the parser tries to find a matching end tag. If the next end tag
belongs to someone else, or the file ends, the would-be body is turned back into siblings.

```cfml
<cfhttp url="https://x" result="r">       <!--- free body --->
<cfif r.status_code EQ 200>ok</cfif>
<!--- no </cfhttp> before EOF: the cfif and the text become siblings after cfhttp --->

<cfif x><cfparam name="y" default="1"></cfif>   <!--- cfparam (free) closes implicitly at </cfif> --->

<cfif x><cfset a = 1></cfset></cfif>            <!--- error: cfset cannot have an end tag --->
<cfoutput><b>#x#</b></cfoutput>                 <!--- "</b>" is text inside cfoutput --->
```

**Stray end tags:**

* At the root, `</cfX>` with no open tag is an **error** (§3).
* Inside a `free` tag it closes that tag implicitly, and the error then comes from the root.
* Inside a `must` tag it is a mismatch error.

### 4.10 Tag-dependent bodies (cfscript) (`CFMLTransformer.java:862-905`)

* The TLT's `tdbt-class` names the body parser. In core only `cfscript` has one: the CFML script
  parser. Its handling of `<cfscript>…</cfscript>` is in the script spec.
* The script parser gets the cursor right after `>`, together with the tag's full name. It parses
  statements until, **at a statement boundary**, it sees `</` + optional whitespace + that full
  name, case-insensitive (`AbstrCFMLScriptTransformer.java:2746-2750`). A `</cfscript>` inside a
  script string literal or comment therefore does not end the body. **Probe (Lucee 7.1.2.195):**
  whitespace after `</` is not accepted in practice: `<cfscript>x=1;</ cfscript>` fails with
  "invalid construct" at the `</`.
* Back in the tag parser: `</` must follow. If it does not, it is an **error** ("invalid
  construct"). If the script body contained a component, a special component-flavoured error is
  raised, which the file-level retry logic does not retry (§4.16). After `</`, the namespace must
  be identical (else an error), the name must be identical (else an error, with the position reset
  to the start tag), then optional whitespace, then `>` (else an error).
* The hash setting has no effect on a tag-dependent body.

### 4.11 When `#…#` is live in text

`parseExpression` starts false and becomes true inside the body of:

* any TLT with `body-rtexprvalue` true. In core: **`cfoutput`**, **`cfquery`** and `cfobjectcache`
  (the last has an empty body, so it does not matter);
* `cfcomponent` and `cffunction` **only when** the attribute `output` is the literal `true`, set by
  the attribute evaluators (§5.3);
* any tag nested anywhere inside one of the above. The setting is inherited and never turned off.

It is **not** live in `cfsavecontent`, `cfmail`, `cfloop` and so on, unless they are inside
`cfoutput`. In attribute values it is always live, because quoted strings interpolate (§4.5).

```cfml
<cfmail …>Hi #name#</cfmail>                    <!--- "#name#" is literal text in the tag
                                                      layer (runtime may still evaluate) --->
<cfoutput><cfloop …>#i#</cfloop></cfoutput>     <!--- live: inherited --->
<cffunction name="f" output="true">#x#</cffunction>   <!--- live --->
<cffunction name="g" output="#true#">…</cffunction>   <!--- error: output must be a literal boolean --->
```

### 4.12 cfquery and cfsavecontent bodies

* `cfquery` has a `free` body with hashes on. The body is ordinary template content: text, `#…#`
  and nested tags such as `cfqueryparam` and `cfif`. Nothing is tag-dependent.
* The post-pass **Query** evaluator:
  * requires either an `sql` attribute or a body, else an error;
  * marks every non-literal `#…#` output in the body, recursively, for single-quote escaping at
    runtime. It makes exceptions for `preserveSingleQuotes(...)` (unwrapped), `listQualify(...)`
    (an extra argument is appended), `quotedValueList`/`valueList` and UDF calls
    (`evaluator/impl/Query.java`).
  * This has no parse impact, but a tooling AST may want to expose "in SQL context".
* `cfsavecontent` has a `must` body with hashes **off**. Its body is ordinary template content.

### 4.13 Empty-body tags written with an end tag, and `cfelse`/`cfelseif`

* `cfelse` and `cfelseif` are **empty-body tags placed inside the flat body of `cfif`**. The
  parser does not build if/else-if/else branches. The body of `cfif` is one list in which
  `cfelseif`/`cfelse` nodes act as separators. Branches are split later
  (`bytecode/statement/tag/TagIf.java:45-75`). Post-pass checks (§6): they must be *direct*
  children of `cfif`, there is at most one `cfelse`, and no `cfelseif` comes after `cfelse`.
* The same flat-children pattern applies to `cfswitch`/`cfcase`/`cfdefaultcase` and to
  `cftry`/`cfcatch`/`cffinally`.

### 4.14 Custom tag prefixes via `cfimport` (`evaluator/impl/Import.java`, `CFMLTransformer.java:1010-1047`, `CustomTagLib.java`)

* `cfimport` is an empty-body tag. Its evaluator runs at **execute time**, right after the tag is
  parsed. Everything after it in the same file sees the new prefix, and nothing before it does.
* The `prefix` and `taglib` attributes must both be present and must be **constant strings**, else
  an error. They cannot be combined with `path`. With neither, `path` is required and must be a
  constant; `path` only records a component or Java import and does not change tag parsing.
* The namespace is the trimmed `prefix`. The separator is `:`, or **empty when the prefix is
  empty**.
* `taglib` is resolved as follows: the path is normalised (`\` becomes `/`, config placeholders are
  replaced), then:
  * an existing file (`.tld`/`.tldx`, or a `.jar` holding one) is loaded as a JSP-style tag
    library, with the namespace forced to the prefix;
  * otherwise a directory-style custom-tag library is created for that path: root-relative through
    mappings, or relative to the current file;
  * otherwise it is an **error** (invalid taglib).
* A directory-style library resolves **every** name as an appendix tag with an empty base name.
  The whole name becomes the appendix, the body is `free`, attributes are `dynamic`, hashes are
  off, and a hidden required attribute holds the taglib path (`CustomTagLib.java:47-67`).
* Merging: importing the same prefix again appends the directory to the existing directory library
  (paths joined with the platform path separator). Mixing a TLD library and a directory library
  under one prefix chains them (`CFMLTransformer.java:1016-1031`). Reviewer note: the chaining
  code in `CustomTagLib.append` builds a new array but never stores it once there is already more
  than one entry, so a third or later chained library seems to be dropped (see §8).

```cfml
<cfimport prefix="ui" taglib="/tags/ui">
<ui:button label="Save"/>            <!--- custom tag "button" from /tags/ui --->
<cfimport prefix="" taglib="/tags">   <!--- empty prefix: EVERY "<name" after this is a custom
                                           tag, including "<div>" (page TLs are tried first) --->
```

### 4.15 `cfprocessingdirective` and `cfpageencoding` (`evaluator/impl/ProcessingDirective.java`, `PageEncoding.java`, `CFMLTransformer.java:169-231`)

* Both run at **execute time**. The parse-relevant attributes of `cfprocessingdirective` are
  `pageEncoding`, `preserveCase` and `executionLog`. Each must be a **constant**, else an error.
  `preserveCase` and `executionLog` must be constant booleans.
* `preserveCase="true"` means dot-notation keys keep their case (`dotNotationUpper = false`);
  `"false"` means they are upper-cased.
* If any value *differs* from the setting currently in force, the parser **aborts with a restart
  signal** carrying the new settings. The file-level driver catches it, reloads the file (with the
  new charset, if any) and **parses again from the start**. It also records which settings were
  forced. A second directive in the restarted parse that tries to change an already forced setting
  is an **error** ("already set").
* Consequences for a new implementation:
  * the directive affects the **whole file**, including text before it;
  * only the *first* effective value per setting counts;
  * a directive with constant values equal to the current settings is a no-op.
* `cfpageencoding charset="…"`: same mechanism, charset only. It is ignored when the file is
  already read as UTF-8 or the charset already matches.
* `suppressWhiteSpace` has no parse-time effect. It is a runtime output filter in the tag class.
  Its body is `free`, with hashes off.
* For an editor or LSP: `pageEncoding` matters only for decoding bytes. `preserveCase` changes
  nothing structural.

### 4.16 File-kind detection: template vs script vs component (`CFMLTransformer.java:151-357`)

Extension constants live in `lucee/runtime/config/Constants.java`, which is *not* in this
checkout. The values below are the well-known ones and are inferred: script files `.cfs`,
component files `.cfc`, script tag name `script`, component tag name `component`.

1. **Script files (`.cfs`)**: the text is always wrapped as `<cfscript>` + source + `\n</cfscript>`.
   The position offset is set to the prefix length (§2.2).
2. **Component files (`.cfc`)**: the file is wrapped in the same way (marked "wrapped in script")
   **if** either:
   * the text contains neither `<cf` nor `</cf` anywhere (case-insensitive, and that includes
     strings and comments); or
   * the text *starts with a script component* (`CFMLTransformer.java:317-357`). After skipping
     whitespace, BOM (U+FEFF), `/*…*/` and `//…` comments (but **not** `<!--- --->`), the
     lower-cased text begins with:
     * `abstract` or `final`, then whitespace, then the word `component`;
     * `import` followed by whitespace;
     * the word `component` or `interface`.

     "Word" means it is followed by end of text, whitespace or `{`. An unterminated `/*` or a `//`
     with no newline makes this check answer "no".
3. Otherwise the file is parsed as a **tag template**.
4. **Fallback for `.cfc`** that was not wrapped:
   * If the tag parse throws an ordinary error, the error is remembered.
   * If the parse succeeded but produced a plain page with no component anywhere (searching tag
     bodies recursively, so `<cfscript>component{…}</cfscript>` counts), the file is **parsed
     again wrapped in cfscript**. The second result is used only if it yields a component or
     interface. Otherwise the *original* tag-parse error is thrown, if there was one.
   * A component-flavoured error from a script body is never retried.
5. Outside AST mode, a `.cfc` whose result is neither a component nor an interface is an **error**
   (the file must contain a component or an interface).
6. **Tag-syntax components:** `<cfcomponent>` and `<cfinterface>` are `must` tags with mixed
   attributes. The post-pass **Component** evaluator (§6) requires them at page level. One is also
   allowed as a direct child of a root-level `<cfscript>`; it is then *moved* to page level,
   together with any `import` statements from that script. It is an **error** inside any other tag,
   and an error in a non-`.cfc` file (except inline components, a script feature). The first one
   in the file is the *main* component. Later ones are sub-components and need a literal `name`.

```cfml
<!--- Foo.cfc, tag syntax --->
<cfcomponent output="false" extends="Base">
  <cffunction name="hi" access="public" returntype="string">
    <cfargument name="who" type="string" required="true">
    <cfreturn "hi " & arguments.who>
  </cffunction>
</cfcomponent>
```

### 4.17 Code islands (tag syntax inside script)

In script, a run of three backticks starts a *code island*. The script parser starts a nested tag
parser in island mode (`AbstrCFMLScriptTransformer.java:2215-2232`). In island mode:

* at the start of a literal, and wherever a literal is scanned, six backticks mean three literal
  backticks, and three backticks **end** the island (`CFMLTransformer.java:591-601,642-655,680-720`);
* the island shares the enclosing evaluator pool, so its post-pass runs with the enclosing file;
* after the island ends, the script parser requires the closing three backticks, else an error.

```cfml
<cfscript>
  name = "x";
  ```<cfoutput>Hello #name#</cfoutput>```
</cfscript>
```

### 4.18 Tags whose body is parsed differently: summary

| Tag | What differs |
|---|---|
| `cfscript` | tag-dependent: the script parser takes the whole body (§4.10) |
| `cfoutput`, `cfquery` | hashes on in the body (§4.11) |
| `cfcomponent`, `cffunction` | hashes on only when `output` is the literal true (attribute evaluators) |
| `cfset`, `cfif`, `cfelseif`, `cfreturn`, `cfbreak`, `cfcontinue` | the attribute is one expression (§4.6) |
| `cfwhile` | named `condition=`, or falls back to a bare expression |
| `cfloop` | `condition` is read raw (not live) and parsed as an expression in the post-pass |
| `cflocation` | `abort` is read raw |
| `cftransaction` | body-content becomes `empty` when it has `action` **and** is nested inside another `cftransaction` (attribute evaluator `attributes/impl/Transaction.java`) |
| `cfimport`, `cfprocessingdirective`, `cfpageencoding` | change parser state or restart the parse (§4.14–4.15) |
| `cf_*`, `cfx_*`, `prefix:*` | custom tags via appendix resolution (§4.4, §4.14) |

### 4.19 AST mode differences (the `data.ast` flag, used by tooling)

* Unknown tags become generic tags instead of errors (§4.4).
* Attribute values always use the full expression parser, even for non-`rtexprvalue` attributes
  (`CFMLTransformer.java:1383`).
* The attributes are snapshotted *before* attribute evaluators run (`CFMLTransformer.java:832`).
* Post-pass rewrites are skipped:
  * the Query body is not rewritten;
  * a component inside cfscript is not moved to the root;
  * a `.cfc` need not contain a component.

---

## 5. Tag-library-driven behaviour

### 5.1 TLD fields that matter to a parser (`TagLibFactory.java:256-410`)

**Library level:**

| Field | Effect |
|---|---|
| `name-space`, `name-space-separator` | the prefix matched after `<`. Lower-cased. Core: `cf` + empty |
| `ignore-unknow-tags` (sic) | unknown names become text instead of an error |
| `el-class` | the expression transformer used for `#…#` and attribute values |

**Tag level:**

| Field | Effect |
|---|---|
| `name` | stored lower-cased (original case kept separately) |
| `body-content` / `bodycontent` | §4.8 |
| `body-rtexprvalue` | hashes on in the body |
| `attribute-type` | fixed/mixed/dynamic/noname (§4.5) |
| `attribute-min`, `attribute-max` | attribute count limits. A max of 0 means no limit |
| `appendix` | name-prefix matching (§4.4) |
| `status` | `unimplemented` is a parse error. deprecated/hidden: no effect |
| `tdbt-class` | tag-dependent body parser |
| `tte-class` | evaluator (execute and post-pass) |
| `att-class` | attribute evaluator (right after the attributes, before the body) |
| `ttt-class` | which tree-node class to create. Use it as the *node kind* in a new AST |
| `att-undefined-value` / `att-default-value` | value for valueless attributes |
| `handle-exception`, `allow-removing-literal`, `tag-class`, `script` | not used by the tag parser. `script` drives the *script* syntax of tags (see the script spec). `allow-removing-literal` is used by `cfsilent` (§6) |

**Attribute level:**

| Field | Effect |
|---|---|
| `name` | lower-cased canonical name |
| `alias` | comma list of alternative names (case-insensitive) |
| `type` | declared type; the value is wrapped in a cast |
| `required` | required check (§4.5) |
| `rtexprvalue` | live expression (true, the default) or raw read |
| `default-value` | inserted when absent |
| `undefined-value` | value when written without `=` |
| `noname` | enables the noname fallback (§4.5) |
| `default` | enables the default attribute without a name (§4.5) |

### 5.2 Core tags with special parsing (`core-base.tld`, extracted)

Columns: `body` is body-content; `attrs` is attribute-type; `#` means body-rtexprvalue true;
`tte`, `ttt`, `tdbt` and `att` mark the class fields present. Tags not listed are ordinary:
`fixed` attributes with `empty` or `free` bodies. Casing is as in the TLD.

| Tag | body | attrs | # | hooks | Notes |
|---|---|---|---|---|---|
| `script` | tagdependent | fixed (`language`) | | tte, ttt, tdbt | script parser body |
| `output` | must | fixed | **yes** | tte, ttt | |
| `Query` | free | fixed | **yes** | tte | alias `name`↔`variable` |
| `ObjectCache` | empty | fixed | yes | | |
| `set` | empty | noname | | ttt | attribute `noName` (any) |
| `if` | must | noname | | ttt | `condition` (boolean) |
| `elseIf` | empty | noname | | tte | direct child of if |
| `else` | empty | fixed | | tte | direct child of if |
| `return` | empty | noname | | ttt | `expr` (any) |
| `break` / `Continue` | empty | noname | | tte, ttt | `label` (string) |
| `while` | must | fixed | | tte, ttt | `condition` has noname → fallback |
| `loop` | must | fixed | | tte, ttt | `condition` rtexpr=false; alias `index`↔`key`, `item`↔`value` |
| `location` | free | fixed | | | `abort` rtexpr=false |
| `component` | must | mixed | | tte, ttt, att | output=true turns hashes on |
| `Interface` | must | mixed | | tte, ttt | |
| `function` | must | mixed | | tte, ttt, att | output=true turns hashes on |
| `argument` | empty | mixed | | tte | |
| `property` | empty | mixed | | tte, ttt | |
| `Static` | must | fixed (none) | | tte | |
| `Import` | empty | fixed | | tte, ttt | alters the TL set |
| `processingDirective` | free | fixed | | tte | may restart the parse |
| `pageEncoding` | free | fixed | | tte | may restart the parse |
| `Transaction` | must | fixed | | att | may become empty |
| `Try` | must | fixed | | tte, ttt | |
| `catch` | must | dynamic, min 0 | | tte | |
| `Finally` | must | fixed | | | |
| `Switch` | must | fixed | | ttt | `expression` required |
| `case` / `defaultCase` | must | fixed | | tte / – | |
| `SaveContent` | must | fixed | | | hashes **off** |
| `Silent` | must | fixed | | tte | |
| `Lock`, `Timer`, `Stopwatch`, `login`, `xml`, `Table`, `formClassic`, `SelectClassic` | must | fixed | | (Lock: tte) | end tag required |
| `Thread` | free | mixed | | tte, ttt | |
| `Timeout` | free | fixed | | tte, ttt | |
| `Param` | free | mixed | | ttt | implicit close is typical |
| `invoke` | free | mixed | | | |
| `Module` | free | dynamic, min 1 | | | |
| `Setting` | free | fixed, min 1 | | | |
| `_` | free | dynamic | | appendix | `cf_name` custom tags; valueless attributes = `true` |
| `x_` | empty | dynamic | | appendix | `cfx_name` |
| `Include` | empty | fixed | | ttt | |
| `rethrow`, `retry`, `Throw` | empty | fixed | | tte (+ttt) | |
| `Cache`, `File`, `Log` | free/free/empty | fixed | | tte | |
| `Div`, `NTAuthenticate` | — | — | | status unimplemented | parse error |
| `Object` | empty | (absent → fixed) | | | |
| `admin`, `LuceeConfiguration`, `LuceeAI`, `LuceeAIInquiry` | … | … | | status hidden | parsed normally |

Default attributes (usable without a name): `flush.throwonerror`, `htmlHead.force`,
`Log.application`, `LuceeAI.throwonerror`.

Core-base defines only 106 tags. Well-known tags such as `cfdump`, `cfmail`, `cfchart` and
`cfform` come from extensions or from CFML-implemented tag libraries that config loads. Neither is
in this checkout. (`cfqueryparam` *is* in core-base, with no evaluator.) That is why evaluators such as
`Mail`, `MailParam`, `Chartseries`, `TreeItem`, `Sprite`, `QueryParam` and `HttpParam` exist but
are not wired up in core-base.

### 5.3 Attribute evaluators (run after the attributes, before the body)

| Class | Tags | Effect |
|---|---|---|
| `attributes/impl/Component.java` | component | turns body hashes off, then on if `output` is literal true. It is an error if `output` is present but not a literal boolean |
| `attributes/impl/Function.java` | function | the same for `output`: it must be a literal boolean, possibly after a cast |
| `attributes/impl/Transaction.java` | Transaction | nested inside another transaction **and** has `action`: treated as `empty` (no end tag expected) |

Note: the component and function evaluators change the *shared* TLT object. This works only
because the flag is reset on every use.

---

## 6. Evaluator summary (post-pass unless marked *exec*)

"Ancestor" means any enclosing tag; "direct" means the immediate parent tag. Messages are
paraphrased.

| Evaluator | Wired to (core-base) | Parse-relevant rule or rewrite | Semantic-only notes |
|---|---|---|---|
| Output | output | error if a `query` cfoutput is nested in another `query` cfoutput; error if `maxrows` and `endrow` are both used | classifies normal/query/group/inner; propagates `encodeFor` to child outputs |
| Query | Query | error if there is no `sql` attribute and no body | marks `#…#` in the body for quote escaping (§4.12) |
| Loop (*exec* + post) | loop | *exec*: a literal `label` is moved out of the attributes. Post: checks that the attribute combination is valid per loop kind (file/list/array/times/struct/collection/from-to/condition/query/group) and errors on invalid mixes; `times` must be alone; `condition` must be alone and not in script; **parses the `condition` string as an expression** | sets the loop kind |
| While | while | a literal `label` is moved to the node | |
| Break / Continue | break, Continue | the label comes from a variable name or a literal string; error unless inside a loop or while (or a script loop) with that label | |
| Function | function | `modifier` must be a literal abstract, final or static; abstract ⇒ the body holds only `cfargument`; `output` and `bufferOutput` must be literal booleans; `localMode` must be valid; **every attribute must be a literal**; outside cfc/interface files the name must not clash with a built-in function; `static` ⇒ moved into the static body | TagFunction is also registered on the page during the parse (`CFMLTransformer.java:999`) |
| Argument | argument | must be a **direct** child of function; `passBy` must be value, ref or reference; `type` and `name` literal checks; boolean and number defaults are turned into literals | |
| Component | component | page level only (or inside a root cfscript, then moved); `.cfc` only unless inline; a sub-component needs a literal name; `initMethod` is rejected; `output`, `extends`, `implements` and `modifier` must be literals; `implements` is split into `java:` and `cfml:` lists; `javasettings` must be a non-empty string of valid JSON, or end in `.json` | |
| Interface | Interface | Component rules, plus the body may contain only `cffunction` (bodies limited to arguments) and `cfimport`; `access` is forced to public and must be literal public | |
| Property | property | must be a **direct** child of component | |
| Static | Static | must be a child or grandchild of component; its children move into a static body | |
| Import (*exec*) | Import | §4.14 | |
| ProcessingDirective (*exec*) | processingDirective | §4.15 | |
| PageEncoding (*exec*) | pageEncoding | §4.15 | |
| Try | Try | needs ≥1 catch or finally; ≤1 finally; a try with only catch/finally children is **removed** | |
| Catch | catch | ancestor `cftry` (ChildEvaluator) | |
| Case | case | ancestor `cfswitch` | |
| Else | else | direct child of if; no elseif after it; only one else | |
| ElseIf | elseIf | direct child of if | |
| ReThrow | rethrow | inside a cfcatch or a script catch | |
| Retry | retry | ancestor cfcatch or a script try-catch | |
| Throw | Throw | `message` and `object` are mutually exclusive | |
| Log | Log | needs `text`, `exception` or `attributecollection` | |
| Silent | Silent | — | removes literal text children, recursing into children flagged allow-removing-literal |
| Lock, Cache | Lock, Cache | — | add a random id attribute |
| TagThread, TagTimeout | Thread, Timeout | — | node initialisation |
| File, Return, Script | File / (none) / script | no-ops | |
| Not wired in core-base (used by extension TLDs) | | QueryParam (ancestor query), InvokeArgument (ancestor invoke), HttpParam (ancestor http), MailParam (none), MailPart (ancestor mail), ProcParam/ProcResult (ancestor storedproc), ReportParam (ancestor report), TreeItem (ancestor tree), Chartseries (ancestor chart), Chartdata (ancestor chartseries), Mail (`query` ⇒ wrapped in a synthetic cfoutput), Sprite | |

Timing matters for implementers. Execute-phase hooks see the tag complete, with its body, at the
moment its end tag is consumed, in document order of *end* tags. Post-pass hooks run after the
whole file is parsed, in document order of *start* tags, with the full tree available
(`CFMLTransformer.java:479-484`, `EvaluatorPool.java`). Errors from the post-pass report the cursor
position recorded just after the tag name.

---

## 7. Errors and positions

### 7.1 Error model

* **One error, then stop.** Every problem raises a template exception. The parse unwinds, and the
  evaluator queue is cleared (`CFMLTransformer.java:487-490`). There is no recovery, no error node
  and no partial tree for callers. The only "retries" are the processing-directive restart (§4.15)
  and the `.cfc` script fallback (§4.16).
* The exception's location is the cursor at the moment it is thrown. Where noted, the parser first
  rewinds the cursor to make the location more useful:

| Condition | Location |
|---|---|
| comment not terminated | just after `<!---` |
| undefined tag / tag not implemented | after the tag name |
| attribute not allowed / duplicate | after the attribute name |
| too few / too many / required attribute missing | end of the attribute list |
| simple value contains a quote or `#` | at that character |
| string not closed | end of input |
| tag not closed | where `>` or `/>` was expected |
| no matching end tag (`must`) | **start of the start tag** |
| start and end tag do not match | **start of the start tag**; the message names the line of the wrong end tag |
| end tag not allowed on an empty-body tag | after the end-tag name |
| end tag not closed | where `>` was expected |
| end tag at root with no start | after the end-tag name |
| `#` not terminated in text | where the expression stopped |
| evaluator (post-pass) error | just after the tag name of the offending tag |
| execute-phase error | at the end of that tag |

* Many tag errors carry extra detail: a usage *pattern* built from the TLT (required and optional
  attributes with their types, then `...` for mixed/dynamic, then the end-tag shape) and a
  documentation block (`CFMLTransformer.java:1465-1556`). This is useful for LSP hover and
  diagnostics.

### 7.2 Node positions

* A tag node is created with two positions: the position of `<` (start) and the position just
  after the tag name. After the body has been processed, the end is overwritten with the position
  after the end tag's `>`, or after the start tag's `>`/`/>` if there is no body
  (`CFMLTransformer.java:751,799,998`).
* **Implicitly closed free tags never get an end set**; the default from the constructor stays
  (`CFMLTransformer.java:938-939,985-987`).
* Text nodes span their raw slice. Output (`#…#`) nodes span from after the opening `#` to after
  the closing `#`.
* Attributes keep the raw source slice of their value (`Attribute.sliceSource`,
  `CFMLTransformer.java:1272-1274`). That is useful for round-tripping.

### 7.3 Recommendations for a tolerant (LSP) implementation

These are not Lucee behaviour; they list where Lucee would stop:

* To stay compatible for *valid* code, a new parser must reproduce:
  * the "free body, implicit close" rule;
  * "`>` ends a tag expression";
  * "hashes off outside cfoutput";
  * appendix resolution;
  * the `.cfc` and `.cfs` wrapping rules.
* For invalid code, the table in §7.1 gives the diagnostic to emit and where to resume.
  Sensible resume points: the next `<`, the end of a tag, or closing an unmatched `must` tag at
  the mismatched end tag.

---

## 8. Open questions and things not determined

Probes below were run with `pnpm run lucee:probe "<code>" --mode tag|script` (Lucee 7.1.2.195, `astFromString`), on 2027-01-01. Each item is marked **Answered** (with the probe input) or **Open** (with the reason).

1. **Config defaults.**
   * `handleUnQuotedAttrValueAsString`: **Answered.** The root node of every tree says
     `"handleUnquotedAttrValueAsString":true`, so the "as string" reading of §4.5 is right.
     `<cfhttp url=a.b.c method=get timeout=#x# port=1+2>` gives `StringLiteral "a.b.c"`, `StringLiteral "get"`,
     `Identifier X` (for `#x#`) and `CastExpression number(StringLiteral "1+2")`.
   * `dotNotationUpperCase`: **Answered.** `true` in every tree. Identifiers and dot keys are upper-cased
     (`<cfset x=1>` has `Identifier X`), attribute names and tag names are lower-cased.
   * The template charset: **Open**, not testable with `astFromString` (it takes a string, not a file).
2. **`Constants.java` is missing.** **Answered** for the names: the script tag is `script` (`<cfscript>` gives `name:"script"`, `fullname:"cfscript"`)
   and the component tag is `component` (`<cfcomponent>` gives `name:"component"`, `fullname:"cfcomponent"`). The
   extension list (`cfs`, `cfc` and others) is **open**: not testable with `astFromString`, which takes a string and a
   mode. The goldens tool picks the mode itself (`.cfs` is script, see CONTRIBUTING.md).
3. **UTF-8 BOM.** **Answered for `astFromString`:** it does not strip a BOM. `"\uFEFF<cfset x=1>"` in tag mode
   gives a one-character `StringLiteral` (offsets 0 to 1) and then the tag at offset 1. In script mode
   `"\uFEFFx=1;"` is a syntax error. Whether Lucee strips a BOM when it reads a file is **open** (not testable with
   `astFromString`). The parser must therefore treat a BOM as text in tag mode and should skip it at the start of a
   file, never reporting it.
4. **Alias bug in the required-attribute check.** **Answered: the bug is real.** `<cfdbinfo variable="x"
   type="tables" datasource="d">` fails with "attribute [name] is required for tag [cfdbinfo]", and so does
   `<cfprocresult variable="x">`. Do not copy it: the parser never flags a missing required attribute when an alias
   of it is present (and per the global rule it does not report missing attributes at all unless Lucee would
   certainly do so).
5. **Duplicate check versus aliases.** **Answered.** `<cfdbinfo name="a" variable="b" type="tables"
   datasource="d">` passes, and the tree has **one** attribute `name` whose value is `"b"`, so the last written
   value wins and the alias is folded into the tag's own name. The same name twice (`<cfmail to="a" to="b" …>`) is
   the error "you can't use the same tag attribute [to] twice".
6. **Root end tag when the TL ignores unknown tags.** **Open:** applies only to third-party tag libraries, not
   testable with `astFromString`.
7. **`CustomTagLib.append`.** **Open:** not testable with `astFromString` (no third-party tag libraries).
8. **Other tag libraries.** **Partly answered.** Tags outside core-base parse as built-in tags with the attributes
   they were given (`<cfmodule template="a" Foo="1" bar=2 BAZ>` gives attributes `template`, `foo`, `bar`, `baz`;
   `baz` without a value is `BooleanLiteral true`). `cfdump`, `cfmail`, `cfhttp` and others are known. The full
   attribute list per tag still comes from the Lucee docs export.
9. **Exact column and line of errors.** **Answered.** Error messages report `[line:column]` with a **1-based** column
   (`</cfif>` alone: `[1:7]`, after the tag; `<cfif a>x`: `[1:1]`, at the tag start; `  <cfelse x y>` on line 3:
   `[3:12]`). In script mode the source is wrapped in `<cfscript>`, so a column on line 1 is 10 too high
   (`é = 1;` fails at `[1:11]`). Error positions are not part of the parser's contract, only "an error exists".
   The AST columns use a different base (see 04 §9, item 4).
10. **Dialects.** **Answered:** no dialect switch is visible. `astFromString` parses everything in one dialect.
11. **Version-specific fixes.** Code islands **answered**: in script, `` ```hello``` `` gives a `TagIsland` with one
    `ExpressionStatement "hello"`; in `<cfscript>` in a tag file
    `"<cfscript>\n```<b>hi</b>```\n</cfscript>"` gives a `TagIsland` too. A code island is not allowed
    where an expression is expected (`x = ```a #b# c```;` is a syntax error).
12. **Code island escape edge cases.** **Partly answered.** Six backticks in tag-mode text are plain text:
    `<cfoutput>``````</cfoutput>` gives `StringLiteral "``````"` (no island outside script). Their behaviour
    inside a script island is **open**.
