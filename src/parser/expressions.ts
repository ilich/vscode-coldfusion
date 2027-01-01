// Expressions (docs/parser/lucee-behaviour/03-expressions.md).
//
// Interim stub until the real expression parser lands. It recognises only simple expressions
// (an identifier, `true`, `false`, `null`, a number, a string without `#`, and `identifier = simple`)
// and gives them the nodes the real parser will give. Anything else is skipped as one ErrorNode,
// balanced over brackets and strings, and reported as nothing, so parse() still round-trips.

import type { Assignment, ErrorNode, Expression, Identifier, StringLiteral, StringText } from "./ast";
import { isIdentifierPart, type ParserContext } from "./context";

/** Where an expression ends besides its own grammar. */
export interface ExpressionStops {
    /** `>` ends it (a tag attribute). */
    tagEnd?: boolean;
    /** `#` ends it (inside `#…#`). */
    hashEnd?: boolean;
    /** `:` ends it (a `case` value), not a function listener. */
    colon?: boolean;
}

function isDigit(c: number): boolean {
    return c >= 48 && c <= 57;
}

/** Parses one expression at the cursor. */
export function parseExpression(ctx: ParserContext, stops?: ExpressionStops): Expression {
    ctx.skipTrivia(ctx.flags.inTagAttribute || stops?.tagEnd ? "tag" : "script");
    const simple = parseSimple(ctx);
    if (simple === undefined) {
        return skipRun(ctx, stops);
    }
    if (simple.kind === "Identifier") {
        const assignment = parseAssignmentTail(ctx, simple, stops);
        if (assignment !== undefined) {
            return assignment;
        }
    }
    return simple;
}

/** `= simple` after the identifier `target`; undefined (cursor unchanged) if it doesn't follow. */
function parseAssignmentTail(ctx: ParserContext, target: Identifier, stops?: ExpressionStops): Assignment | undefined {
    const mark = ctx.mark();
    const { newline } = ctx.skipTrivia(ctx.flags.inTagAttribute || stops?.tagEnd ? "tag" : "script");
    if (newline || ctx.peek() !== "=" || ctx.peek(1) === "=") {
        ctx.reset(mark);
        return undefined;
    }
    ctx.take("operator", 1);
    ctx.skipTrivia(ctx.flags.inTagAttribute || stops?.tagEnd ? "tag" : "script");
    const value = parseSimple(ctx) ?? skipRun(ctx, stops);
    return { kind: "Assignment", start: target.start, end: ctx.pos, operator: "ASSIGN", target, value };
}

/** A simple expression at the cursor, or undefined with the cursor unchanged. */
function parseSimple(ctx: ParserContext): Expression | undefined {
    const c = ctx.text.charCodeAt(ctx.pos);
    if (ctx.pos >= ctx.end) {
        return undefined;
    }
    if (c === 34 || c === 39) {
        return parseString(ctx, c);
    }
    if (isDigit(c) || (c === 46 && isDigit(ctx.text.charCodeAt(ctx.pos + 1)))) {
        return parseNumber(ctx);
    }
    const length = ctx.identifierLength();
    if (length === 0) {
        return undefined;
    }
    const start = ctx.pos;
    const name = ctx.text.slice(start, start + length);
    const after = ctx.text[start + length];
    if (after === "." || after === "(" || after === "[" || after === ":") {
        return undefined;
    }
    const lowerName = name.toLowerCase();
    if (lowerName === "true" || lowerName === "false") {
        ctx.take("keyword", length);
        return { kind: "BooleanLiteral", start, end: ctx.pos, value: lowerName === "true" };
    }
    if (lowerName === "null") {
        // `null.x` and `null[1]` are variables; those were refused above only when adjacent.
        let i = start + length;
        while (i < ctx.end && (ctx.text[i] === " " || ctx.text[i] === "\t")) {
            i++;
        }
        if (ctx.text[i] === "." || ctx.text[i] === "[") {
            return undefined;
        }
        ctx.take("keyword", length);
        return { kind: "NullLiteral", start, end: ctx.pos };
    }
    ctx.take("identifier", length);
    return { kind: "Identifier", start, end: ctx.pos, name };
}

function parseNumber(ctx: ParserContext): Expression | undefined {
    const { text, pos, end } = ctx;
    let i = pos;
    while (i < end && isDigit(text.charCodeAt(i))) {
        i++;
    }
    let fractionDigits = 0;
    const hasDot = text[i] === "." && i < end;
    if (hasDot) {
        i++;
        while (i < end && isDigit(text.charCodeAt(i))) {
            i++;
            fractionDigits++;
        }
    }
    if ((!hasDot || fractionDigits > 0) && i < end && (text[i] === "e" || text[i] === "E")) {
        let j = i + 1;
        if (text[j] === "+" || text[j] === "-") {
            j++;
        }
        if (j < end && isDigit(text.charCodeAt(j))) {
            while (j < end && isDigit(text.charCodeAt(j))) {
                j++;
            }
            i = j;
        }
    }
    // `1.e5`, `1.toString` and `1abc` are not simple.
    if (i < end && (isIdentifierPart(text.charCodeAt(i)) || text[i] === ".")) {
        return undefined;
    }
    ctx.take("number", i - pos);
    return { kind: "NumberLiteral", start: pos, end: ctx.pos, raw: text.slice(pos, i) };
}

/** Where the string starting with the quote at `from` ends (after its closing quote), or -1. */
function stringEnd(ctx: ParserContext, from: number): number {
    const quote = ctx.text[from];
    let i = from + 1;
    while (i < ctx.end) {
        if (ctx.text[i] === quote) {
            if (ctx.text[i + 1] === quote && i + 1 < ctx.end) {
                i += 2;
                continue;
            }
            return i + 1;
        }
        i++;
    }
    return -1;
}

function parseString(ctx: ParserContext, quoteCode: number): StringLiteral | undefined {
    const start = ctx.pos;
    const quote = quoteCode === 34 ? '"' : "'";
    const end = stringEnd(ctx, start);
    if (end < 0) {
        return undefined;
    }
    const inner = ctx.text.slice(start + 1, end - 1);
    if (inner.includes("#")) {
        return undefined;
    }
    ctx.take("stringQuote", 1);
    const parts: StringText[] = [];
    if (inner.length > 0) {
        const textStart = ctx.pos;
        ctx.take("stringText", inner.length);
        parts.push({
            kind: "StringText",
            start: textStart,
            end: ctx.pos,
            value: inner.split(quote + quote).join(quote),
        });
    }
    ctx.take("stringQuote", 1);
    return { kind: "StringLiteral", start, end: ctx.pos, quote, parts };
}

/** Skips a balanced run as one ErrorNode, or returns a zero-width Missing if it is empty. */
function skipRun(ctx: ParserContext, stops?: ExpressionStops): Expression {
    const { text, end: regionEnd } = ctx;
    const start = ctx.pos;
    let i = start;
    let depth = 0;
    while (i < regionEnd) {
        const c = text[i];
        if (c === '"' || c === "'") {
            const close = stringEnd(ctx, i);
            i = close < 0 ? regionEnd : close;
            continue;
        }
        if (c === "(" || c === "[" || (c === "{" && depth > 0)) {
            depth++;
        } else if (depth > 0 && (c === ")" || c === "]" || c === "}")) {
            depth--;
        } else if (depth === 0) {
            if (
                c === ";" ||
                c === "," ||
                c === ")" ||
                c === "]" ||
                c === "}" ||
                c === "{" ||
                c === "\n" ||
                c === "\r" ||
                (c === ">" && stops?.tagEnd) ||
                (c === "#" && stops?.hashEnd)
            ) {
                break;
            }
        }
        i++;
    }
    if (i === start) {
        return ctx.missing("an expression");
    }
    ctx.take("error", i - start);
    const node: ErrorNode = { kind: "ErrorNode", start, end: ctx.pos };
    return node;
}
