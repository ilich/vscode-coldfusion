# How Lucee parses CFML

These four documents describe how Lucee's parser reads CFML: what it accepts, how it builds the tree and where it stops. They are the reference for our own parser in `src/parser/`.

| Document | Covers |
| --- | --- |
| [01-tags.md](01-tags.md) | Templates: text, CFML tags, attributes, `#…#` output, comments, tag bodies, custom tags, file detection |
| [02-script-statements.md](02-script-statements.md) | CFScript: statements, components, functions, properties, `static`, imports, tags in script, doc comments |
| [03-expressions.md](03-expressions.md) | Expressions: operators and precedence, literals, string interpolation, calls, closures, `new` |
| [04-ast-format.md](04-ast-format.md) | What `astFromString()` returns, and how to compare our tree with it |

They were written from the source of Lucee at commit [`9276b44`](https://github.com/lucee/Lucee/commit/9276b4487bb16f2d8743f16e4cc470e66ed19ba1) (29 December 2026, Lucee 7). The open questions at the end of each document were answered on 2027-01-01 by probing Lucee 7.1.2.195 with `astFromString` (`pnpm run lucee:probe`); what a probe can't settle stays open and is marked. Where a probe contradicts the text, the probe wins.

## Rules for using them

Lucee is licensed under the LGPL 2.1 and this extension under MIT. These documents describe Lucee's behaviour in their own words and contain no Lucee code. Keep it that way:

- Build the parser from these documents and from tests. Don't read or translate Lucee's Java source while writing it.
- When a document is wrong or incomplete, fix the document first (from Lucee's behaviour, its tests or its docs), then the parser.
- The `File.java:line` citations are for reviewers checking the documents, not for implementers.
