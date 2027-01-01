// Syntax errors reported by the parser.

/**
 * - `expected`: something is missing. A `Missing` node marks the place only where the tree has
 *   a field for what is missing (an expression, a value). Many `expected` errors have none, as
 *   the tree has no place for what is missing: the closing `#` of `#…#`, the `;` or line break
 *   that ends a statement, the `>` of an end tag, a `,` or `:` in a literal, `case`, `catch` or
 *   `finally`. The error's range (usually zero width) then marks the place alone.
 * - `unexpected`: text the parser skipped.
 * - `unclosed`: a string, comment, bracket, tag or `cfscript` that runs to the end of the text or
 *   of its region, or a start tag without its `>`.
 * - `mismatchedEndTag`: an end tag closed tags that were still open (reported on the innermost
 *   of them that needs an end tag).
 * - `strayEndTag`: an end tag with no open tag.
 * - `tooDeep`: nesting beyond the parser's depth limit; the rest of the construct is skipped.
 */
export type ErrorCode = "expected" | "unexpected" | "unclosed" | "mismatchedEndTag" | "strayEndTag" | "tooDeep";

/** A syntax error over `[start, end)` of the text (UTF-16 code units). It may be zero width. */
export interface SyntaxError {
    code: ErrorCode;
    message: string;
    start: number;
    end: number;
}
