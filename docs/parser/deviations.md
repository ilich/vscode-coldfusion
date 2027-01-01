# Where the parser differs from Lucee

The parser follows the behaviour documents in [lucee-behaviour](lucee-behaviour/README.md). This file lists
where it does something else on purpose, and why. Lucee stops at the first error; the parser never does, so
everything about recovery is ours and isn't listed here unless it changes how valid code is read.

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
  as text in Lucee (rtexprvalue false); the parser reads `#…#` in them as interpolations.
- **`#…#` in a body of `cffunction` or `cfcomponent`** is live when `output` is the constant `true` or `yes`
  (checked with Lucee 7.1.2.195: `output="yes"` turns hashes on). Other values that cast to true (`1`) leave it off.
- **Stray end tags.** An end tag whose name no open tag has is a `strayEndTag` error and stays text; the open tags
  stay open. Lucee closes a free-body tag it is in implicitly, then fails. An end tag of an empty-body tag
  (`</cfset>`) is a stray end tag too; Lucee reports "can't have an end tag".
- **Mismatched end tags.** An end tag closes the open tags down to the innermost tag of its name: free-body tags
  implicitly, the others with an `unclosed` error each. Lucee stops with a mismatch error.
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
  line. Past 500 open tags, the rest of a tag is skipped as one error node, with one `tooDeep` error.
