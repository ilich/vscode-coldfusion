// Templates: text, tags and `#…#` output (docs/parser/lucee-behaviour/01-tags.md).
//
// Stub until the template parser lands: it reads its region as one Text node, so parse() still
// round-trips.

import type { TemplateNode } from "./ast";
import type { ParserContext } from "./context";

/** Parses template nodes until `until(ctx)` is true or the region ends. */
export function parseTemplate(ctx: ParserContext, until: (ctx: ParserContext) => boolean): TemplateNode[] {
    const start = ctx.pos;
    let end = start;
    while (end < ctx.end) {
        ctx.pos = end;
        if (until(ctx)) {
            break;
        }
        end++;
    }
    ctx.pos = start;
    if (end === start) {
        return [];
    }
    ctx.take("text", end - start);
    return [{ kind: "Text", start, end: ctx.pos }];
}
