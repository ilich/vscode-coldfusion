// Expressions (docs/parser/lucee-behaviour/03-expressions.md).
//
// Stub until the expression parser lands: it skips to the expression's end as one ErrorNode and
// reports nothing, so parse() still round-trips.

import type { ErrorNode, Expression } from "./ast";
import type { ParserContext } from "./context";

/** Where an expression ends besides its own grammar. */
export interface ExpressionStops {
    /** `>` ends it (a tag attribute). */
    tagEnd?: boolean;
    /** `#` ends it (inside `#…#`). */
    hashEnd?: boolean;
}

/** Parses one expression at the cursor. */
export function parseExpression(ctx: ParserContext, stops?: ExpressionStops): Expression {
    const start = ctx.pos;
    let end = start;
    while (end < ctx.end) {
        const c = ctx.text[end];
        if ((stops?.tagEnd && c === ">") || (stops?.hashEnd && c === "#")) {
            break;
        }
        end++;
    }
    ctx.take("error", end - start);
    const node: ErrorNode = { kind: "ErrorNode", start, end: ctx.pos };
    return node;
}
