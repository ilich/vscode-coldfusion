// Script statements and declarations (docs/parser/lucee-behaviour/02-script-statements.md).
//
// Stub until the statement parser lands: it skips its region as one ErrorNode and reports
// nothing, so parse() still round-trips.

import type { Block, ComponentDeclaration, ErrorNode, FunctionExpression, Statement } from "./ast";
import type { ParserContext } from "./context";

function skipUntil(ctx: ParserContext, stop: () => boolean): ErrorNode | undefined {
    const start = ctx.pos;
    let end = start;
    while (end < ctx.end) {
        ctx.pos = end;
        if (stop()) {
            break;
        }
        end++;
    }
    ctx.pos = start;
    if (end === start) {
        return undefined;
    }
    ctx.take("error", end - start);
    return { kind: "ErrorNode", start, end: ctx.pos };
}

/**
 * Parses statements until `until`: the end of the region, a `}` (not consumed) or `</cfscript>`
 * (not consumed).
 */
export function parseScript(ctx: ParserContext, until: "end" | "}" | "</cfscript>"): Statement[] {
    const skipped = skipUntil(ctx, () =>
        until === "}" ? ctx.peek() === "}" : until === "</cfscript>" && ctx.at("</cfscript"),
    );
    return skipped ? [skipped] : [];
}

/** Parses `{ … }` at the cursor. */
export function parseBlock(ctx: ParserContext): Block {
    const start = ctx.pos;
    const body = parseScript(ctx, "}");
    if (ctx.peek() === "}") {
        ctx.take("punctuation", 1);
    }
    return { kind: "Block", start, end: ctx.pos, body };
}

/** Parses the rest of a closure after `function`, which started at `start`. */
export function parseFunctionRest(ctx: ParserContext, start: number): FunctionExpression {
    return { kind: "FunctionExpression", start, end: ctx.pos, modifiers: [], params: [], attributes: [] };
}

/** Parses the rest of an inline component after `component`, which started at `start`. */
export function parseComponentBody(ctx: ParserContext, start: number): ComponentDeclaration {
    const body = parseBlock(ctx);
    return {
        kind: "ComponentDeclaration",
        start,
        end: ctx.pos,
        keyword: "component",
        modifiers: [],
        attributes: [],
        body,
    };
}
