// Expressions (docs/parser/lucee-behaviour/03-expressions.md).
//
// Precedence climbing over the levels of 03 §3. The parser stops without consuming at anything
// that can't continue an expression, trailing whitespace and comments included, so the caller
// sees the line break that may end its statement. Deviations from Lucee are listed in
// docs/parser/deviations.md, "Expressions".

import type {
    Argument,
    ArrayLiteral,
    ArrowFunction,
    AssignmentOperator,
    BinaryOperator,
    Block,
    Call,
    ErrorNode,
    Expression,
    Identifier,
    Interpolation,
    Missing,
    New,
    Parameter,
    StaticAccess,
    StringLiteral,
    StringText,
    StructLiteral,
    StructProperty,
    TypeName,
    VarExpression,
} from "./ast";
import { isIdentifierPart, isIdentifierStart, scanCfmlComment, type ParserContext } from "./context";
import { parseBlock, parseComponentBody, parseFunctionRest } from "./statements";

/** Where an expression ends besides its own grammar. */
export interface ExpressionStops {
    /** `>` ends it (a tag attribute): `>` and `>=` are not operators. */
    tagEnd?: boolean;
    /** `#` ends it (inside `#…#`). */
    hashEnd?: boolean;
    /** `:` ends it (a `case` label): a `:` after a call is not a function listener. */
    colon?: boolean;
}

// The state passed down, as bits.
/** `>` and `>=` are not operators; an unclosed bracket stops at `>` and `/>`. */
const TAG_END = 1;
/** `#` ends the expression and doesn't start a nested `#…#`. */
const HASH_END = 2;
/** A `:` after a call is not a function listener (a ternary middle, a `case` label). */
const NO_LISTENER = 4;
/** Inside `#…#`: an unclosed bracket stops at `#`. */
const IN_HASH = 8;

/** The state inside brackets, where `#` and `:` mean something else. */
function inner(flags: number): number {
    return flags & ~(HASH_END | NO_LISTENER);
}

// Precedence levels of 03 §3, loosest first. Assignment (1) and the conditional (2) are apart.
const IMP = 3;
const EQV = 4;
const XOR = 5;
const OR = 6;
const AND = 7;
const NOT = 8;
const COMPARE = 9;
const CONCAT = 10;
const ADD = 11;
const MOD = 12;
const MULTIPLY = 13;
const POWER = 14;

/**
 * Parses one expression at the cursor (after skipping whitespace and comments). Stops without
 * consuming at anything that can't continue the expression, trailing trivia included, and never
 * consumes a statement terminator. Nothing there gives a `Missing` with an `expected` error.
 */
export function parseExpression(ctx: ParserContext, stops?: ExpressionStops): Expression {
    let flags = 0;
    if (stops?.tagEnd) {
        flags |= TAG_END;
    }
    if (stops?.hashEnd) {
        flags |= HASH_END | IN_HASH;
    }
    if (stops?.colon) {
        flags |= NO_LISTENER;
    }
    ctx.skipTrivia("script");
    return parseAssignment(ctx, flags);
}

// Characters

/** The char code at `i`, or -1 outside the region. */
function code(ctx: ParserContext, i: number): number {
    return i >= 0 && i < ctx.end ? ctx.text.charCodeAt(i) : -1;
}

function isDigit(c: number): boolean {
    return c >= 48 && c <= 57;
}

function isLetter(c: number): boolean {
    return (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
}

function isRawSpace(c: number): boolean {
    return c === 32 || c === 9 || c === 10 || c === 13;
}

function isLineBreak(c: number): boolean {
    return c === 10 || c === 13;
}

/** The index after the raw whitespace (spaces, tabs, line breaks) at `i`. */
function rawSpace(ctx: ParserContext, i: number): number {
    while (i < ctx.end && isRawSpace(ctx.text.charCodeAt(i))) {
        i++;
    }
    return i;
}

/** The index after the whitespace and comments at `i`, without consuming anything. */
function triviaEnd(ctx: ParserContext, i: number): number {
    const text = ctx.text;
    while (i < ctx.end) {
        const c = text.charCodeAt(i);
        if (isRawSpace(c) || c === 0xfeff) {
            i++;
        } else if (c === 47 && code(ctx, i + 1) === 47) {
            while (i < ctx.end && !isLineBreak(text.charCodeAt(i))) {
                i++;
            }
        } else if (c === 47 && code(ctx, i + 1) === 42) {
            const close = text.indexOf("*/", i + 2);
            i = close < 0 || close + 2 > ctx.end ? ctx.end : close + 2;
        } else if (c === 60 && text.startsWith("<!---", i)) {
            i = scanCfmlComment(text, i, ctx.end).end;
        } else {
            break;
        }
    }
    return i;
}

/**
 * The end of the word `w` (lower case) at `i`, ignoring ASCII case, or -1. With `letters`, only
 * a letter or `_` may not follow it (`and`, `mod` …); otherwise no identifier character may
 * (`eq`, `gt` …) (03 §5.16).
 */
function word(ctx: ParserContext, i: number, w: string, letters: boolean): number {
    if (i < 0 || i + w.length > ctx.end) {
        return -1;
    }
    for (let k = 0; k < w.length; k++) {
        let c = ctx.text.charCodeAt(i + k);
        if (c >= 65 && c <= 90) {
            c += 32;
        }
        if (c !== w.charCodeAt(k)) {
            return -1;
        }
    }
    const after = code(ctx, i + w.length);
    const blocked = letters ? isLetter(after) || after === 95 : after >= 0 && isIdentifierPart(after);
    return blocked ? -1 : i + w.length;
}

/** The end of `w` after at least one raw whitespace character at `i`, or -1. */
function spacedWord(ctx: ParserContext, i: number, w: string): number {
    if (i < 0) {
        return -1;
    }
    const j = rawSpace(ctx, i);
    return j > i ? word(ctx, j, w, false) : -1;
}

/** The length of a member name at `i`; unlike an identifier it may start with a digit (03 §2.3). */
function memberNameLength(ctx: ParserContext, i: number): number {
    let j = i;
    while (j < ctx.end && isIdentifierPart(ctx.text.charCodeAt(j))) {
        j++;
    }
    return j - i;
}

function canStartExpression(ctx: ParserContext): boolean {
    const c = code(ctx, ctx.pos);
    return (
        c >= 0 &&
        (isIdentifierStart(c) ||
            isDigit(c) ||
            c === 46 || // .
            c === 34 || // "
            c === 39 || // '
            c === 40 || // (
            c === 91 || // [
            c === 123 || // {
            c === 35 || // #
            c === 33 || // !
            c === 45 || // -
            c === 43) // +
    );
}

// Prescans. Both are memoised per parse and record every nested pair they pass, so nested
// constructs are scanned once. Garbage full of quotes and hashes could still make them rescan
// (Review focus 4), so they share a budget of characters, linear in the region. Once it is spent,
// `ctx.degraded` is set, strings fall back to a same-line scan and parentheses are never arrow
// functions, for the rest of the parse.

interface Prescans {
    /** The results, by the region end they were found with (`withEnd()` narrows it). */
    byEnd: Map<number, { strings: Map<number, number>; parens: Map<number, number> }>;
}

const prescans = new WeakMap<ParserContext, Prescans>();

function prescan(ctx: ParserContext): Prescans {
    let p = prescans.get(ctx);
    if (!p) {
        // The budget is `ctx.prescanBudget`: one for the whole parse, whatever region it reads.
        p = { byEnd: new Map() };
        prescans.set(ctx, p);
    }
    return p;
}

/** The memoised prescan results for the current region end. */
function memo(ctx: ParserContext, p: Prescans): { strings: Map<number, number>; parens: Map<number, number> } {
    let m = p.byEnd.get(ctx.end);
    if (!m) {
        m = { strings: new Map(), parens: new Map() };
        p.byEnd.set(ctx.end, m);
    }
    return m;
}

/** Spends one unit of the prescan budget; false, and `ctx.degraded`, once it is gone. */
function spend(ctx: ParserContext): boolean {
    if (--ctx.prescanBudget > 0) {
        return true;
    }
    ctx.degraded = true;
    return false;
}

/**
 * Sets the prescan budget of `ctx`, in characters. For tests of the fallback only.
 * @internal
 */
export function setPrescanBudgetForTesting(ctx: ParserContext, budget: number): void {
    ctx.prescanBudget = budget;
}

/** Records in `ctx.scans` that a prescan from `start` read up to `end` (-1: to the region end). */
function noteScan(ctx: ParserContext, start: number, end: number): number {
    ctx.scans.push(start, end < 0 ? ctx.end : end);
    return end;
}

/**
 * The offset of the quote that closes the string starting at `start`, or -1 when it isn't
 * closed. Follows `#…#` and the strings nested in them (03 §6.2) with an explicit stack.
 */
function stringEnd(ctx: ParserContext, start: number): number {
    return noteScan(ctx, start, scanStringEnd(ctx, start));
}

function scanStringEnd(ctx: ParserContext, start: number): number {
    const p = prescan(ctx);
    const ends = memo(ctx, p).strings;
    const known = ends.get(start);
    if (known !== undefined) {
        return known;
    }
    if (ctx.prescanBudget <= 0) {
        ctx.degraded = true;
        return plainStringEnd(ctx, start);
    }
    const text = ctx.text;
    const starts: number[] = [start];
    /** The quote of each open string, or 35 (`#`) for an open interpolation. */
    const kinds: number[] = [text.charCodeAt(start)];
    let i = start + 1;
    while (i < ctx.end) {
        if (!spend(ctx)) {
            return plainStringEnd(ctx, start);
        }
        const c = text.charCodeAt(i);
        const kind = kinds[kinds.length - 1];
        if (kind !== 35) {
            if (c === kind || c === 35) {
                if (code(ctx, i + 1) === c) {
                    i += 2;
                    continue;
                }
                if (c === kind) {
                    ends.set(starts.pop()!, i);
                    kinds.pop();
                    if (kinds.length === 0) {
                        return i;
                    }
                } else {
                    starts.push(i);
                    kinds.push(35);
                }
            }
        } else if (c === 34 || c === 39) {
            starts.push(i);
            kinds.push(c);
        } else if (c === 35) {
            starts.pop();
            kinds.pop();
        }
        i++;
    }
    for (let k = 0; k < kinds.length; k++) {
        if (kinds[k] !== 35) {
            ends.set(starts[k], -1);
        }
    }
    return -1;
}

/**
 * The offset of the next lone quote of the string at `start`, ignoring `#`, or -1. In script it
 * must be on the same line.
 */
function plainStringEnd(ctx: ParserContext, start: number): number {
    const quote = ctx.text.charCodeAt(start);
    const sameLine = !ctx.flags.inTagAttribute;
    for (let i = start + 1; i < ctx.end; i++) {
        const c = ctx.text.charCodeAt(i);
        if (sameLine && isLineBreak(c)) {
            return -1;
        }
        if (c === quote) {
            if (code(ctx, i + 1) !== quote) {
                return i;
            }
            i++;
        }
    }
    return -1;
}

/** The offset of the `)` that closes the `(` at `open`, or -1. Skips strings and comments. */
function parenEnd(ctx: ParserContext, open: number): number {
    return noteScan(ctx, open, scanParenEnd(ctx, open));
}

function scanParenEnd(ctx: ParserContext, open: number): number {
    const p = prescan(ctx);
    const ends = memo(ctx, p).parens;
    const known = ends.get(open);
    if (known !== undefined) {
        return known;
    }
    const text = ctx.text;
    const stack: number[] = [];
    let i = open;
    while (i < ctx.end) {
        if (!spend(ctx)) {
            return -1;
        }
        const c = text.charCodeAt(i);
        if (c === 40) {
            stack.push(i);
            i++;
        } else if (c === 41) {
            ends.set(stack.pop()!, i);
            if (stack.length === 0) {
                return i;
            }
            i++;
        } else if (c === 34 || c === 39) {
            const end = stringEnd(ctx, i);
            if (end < 0) {
                break;
            }
            i = end + 1;
        } else if (c === 47 || c === 60) {
            const next = triviaEnd(ctx, i);
            i = next > i ? next : i + 1;
        } else {
            i++;
        }
    }
    for (const o of stack) {
        ends.set(o, -1);
    }
    return -1;
}

// Tokens

/** Takes `[pos, end)` as operator words, with the raw whitespace between words as trivia. */
function takeOperator(ctx: ParserContext, end: number): void {
    while (ctx.pos < end) {
        if (isRawSpace(ctx.text.charCodeAt(ctx.pos))) {
            ctx.skipTrivia("tag");
        } else {
            let i = ctx.pos;
            while (i < end && !isRawSpace(ctx.text.charCodeAt(i))) {
                i++;
            }
            ctx.take("operator", i - ctx.pos);
        }
    }
}

function identifier(ctx: ParserContext, length: number, kind: "identifier" | "keyword" = "identifier"): Identifier {
    const start = ctx.pos;
    ctx.take(kind, length);
    return { kind: "Identifier", start, end: ctx.pos, name: ctx.text.slice(start, ctx.pos) };
}

/** A member name at the cursor, or a `Missing` one. */
function memberName(ctx: ParserContext): Identifier | Missing {
    const length = memberNameLength(ctx, ctx.pos);
    return length > 0 ? identifier(ctx, length) : ctx.missing("member name");
}

// Recovery

/** After `tooDeep`: skips the rest of the construct, with brackets and strings balanced. */
function skipTooDeep(ctx: ParserContext, flags: number): Expression {
    const text = ctx.text;
    const start = ctx.pos;
    let i = start;
    let depth = 0;
    while (i < ctx.end) {
        const c = text.charCodeAt(i);
        if (c === 34 || c === 39) {
            const end = stringEnd(ctx, i);
            i = end < 0 ? ctx.end : end + 1;
            continue;
        }
        if (c === 40 || c === 91 || c === 123) {
            depth++;
        } else if (c === 41 || c === 93 || c === 125) {
            if (depth === 0) {
                break;
            }
            depth--;
        } else if (depth === 0) {
            if (c === 59 || c === 44) {
                break;
            }
            if ((flags & IN_HASH) !== 0 && c === 35) {
                break;
            }
            if ((flags & TAG_END) !== 0 && c === 62) {
                break;
            }
        }
        i++;
    }
    if (i === start) {
        const missing: Missing = { kind: "Missing", start, end: start, expected: "expression" };
        return missing;
    }
    ctx.take("error", i - start);
    const node: ErrorNode = { kind: "ErrorNode", start, end: ctx.pos };
    return node;
}

/**
 * True where an unclosed bracket ends: the end of the region, `;`, a closing bracket of another
 * kind, and the tag end or `#` when the caller waits for them.
 */
function atBracketStop(ctx: ParserContext, flags: number, close: number): boolean {
    const c = code(ctx, ctx.pos);
    if (c < 0 || c === 59) {
        return true;
    }
    if (isLetter(c) && atDeclarationLine(ctx)) {
        return true;
    }
    if ((c === 41 || c === 93 || c === 125) && c !== close) {
        return true;
    }
    if ((flags & TAG_END) !== 0 && (c === 62 || (c === 47 && code(ctx, rawSpace(ctx, ctx.pos + 1)) === 62))) {
        return true;
    }
    return (flags & IN_HASH) !== 0 && c === 35;
}

/** Words that may come before `function` in a declaration (02 §4.9). */
const DECLARATION_WORDS: ReadonlySet<string> = new Set([
    "public",
    "private",
    "remote",
    "package",
    "static",
    "final",
    "abstract",
]);

/**
 * True at the first word of a line that starts a function declaration: up to three modifiers or
 * a type, then `function`, a name and `(`. That never continues an expression, so an unclosed
 * bracket ends before it (recovery: the declarations after a broken line stay declarations).
 */
function atDeclarationLine(ctx: ParserContext): boolean {
    const text = ctx.text;
    let i = ctx.pos - 1;
    while (i >= ctx.start && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) {
        i--;
    }
    if (i >= ctx.start && !isLineBreak(text.charCodeAt(i))) {
        return false;
    }
    let j = ctx.pos;
    for (let words = 0; words < 4; words++) {
        const length = typeNameLength(ctx, j);
        if (length === 0) {
            return false;
        }
        const w = text.slice(j, j + length).toLowerCase();
        const next = rawSpace(ctx, j + length);
        if (w === "function") {
            const nameLength = next > j + length ? memberNameLength(ctx, next) : 0;
            return nameLength > 0 && code(ctx, triviaEnd(ctx, next + nameLength)) === 40;
        }
        if (next === j + length || (words > 0 && !DECLARATION_WORDS.has(w) && !isIdentifierStart(code(ctx, next)))) {
            return false;
        }
        j = next;
    }
    return false;
}

/** Words that start a statement and never an expression element (02 §3.2). */
const STATEMENT_WORDS: readonly string[] = ["var", "return", "if", "for", "while", "switch", "try", "throw"];

/** True at a word that starts a statement (followed by a space or `(`) or a declaration line. */
function atStatementStart(ctx: ParserContext): boolean {
    for (const w of STATEMENT_WORDS) {
        const e = word(ctx, ctx.pos, w, false);
        if (e >= 0 && (isRawSpace(code(ctx, e)) || code(ctx, e) === 40)) {
            return true;
        }
    }
    return atDeclarationLine(ctx);
}

function unclosed(ctx: ParserContext, open: number): void {
    ctx.error("unclosed", `unclosed "${ctx.text[open]}"`, open, open + 1);
}

/**
 * Takes the closing bracket `close` (a char code) after the content of the bracket at `open`.
 * Skips junk before it; at a stop it reports the bracket unclosed and consumes nothing more.
 */
function closeBracket(ctx: ParserContext, flags: number, close: number, open: number): void {
    for (;;) {
        const mark = ctx.mark();
        ctx.skipTrivia("script");
        if (code(ctx, ctx.pos) === close) {
            ctx.take("punctuation", 1);
            return;
        }
        if (atBracketStop(ctx, flags, close)) {
            ctx.reset(mark);
            unclosed(ctx, open);
            return;
        }
        ctx.recover((r) => code(r, r.pos) === close || atBracketStop(r, flags, close), { atLeastOne: true });
    }
}

// Levels

/**
 * Assignment (level 1): `target = value`, right associative. Every nesting goes through here,
 * one depth level each (`ctx.enter()`; Review focus 3). The conditional is inlined to keep the
 * stack frames per nesting level few.
 */
function parseAssignment(ctx: ParserContext, flags: number): Expression {
    if (!ctx.enter()) {
        return skipTooDeep(ctx, flags);
    }
    let target = parseBinary(ctx, flags, IMP);
    let mark = ctx.mark();
    ctx.skipTrivia("script");
    if (ctx.peek() === "?") {
        target = parseConditional(ctx, flags, target);
        mark = ctx.mark();
        ctx.skipTrivia("script");
    }
    const next = code(ctx, ctx.pos + 1);
    if (code(ctx, ctx.pos) === 61 && next !== 61 && next !== 62) {
        ctx.take("operator", 1);
        ctx.skipTrivia("script");
        const value = parseAssignment(ctx, flags);
        target = { kind: "Assignment", start: target.start, end: value.end, operator: "ASSIGN", target, value };
    } else {
        ctx.reset(mark);
    }
    ctx.leave();
    return target;
}

/**
 * The conditional (level 2) after its test, at the `?`: `test ? a : b` and Elvis `a ?: b`, both
 * right associative.
 */
function parseConditional(ctx: ParserContext, flags: number, test: Expression): Expression {
    ctx.take("operator", 1);
    ctx.skipTrivia("script");
    if (ctx.peek() === ":" && ctx.peek(1) !== ":") {
        ctx.take("operator", 1);
        ctx.skipTrivia("script");
        const right = parseAssignment(ctx, flags);
        return { kind: "Binary", start: test.start, end: right.end, operator: "ELVIS", left: test, right };
    }
    const consequent = parseAssignment(ctx, flags | NO_LISTENER);
    const beforeColon = ctx.mark();
    ctx.skipTrivia("script");
    let alternate: Expression;
    if (ctx.peek() === ":" && ctx.peek(1) !== ":") {
        ctx.take("operator", 1);
        ctx.skipTrivia("script");
        alternate = parseAssignment(ctx, flags);
    } else {
        ctx.reset(beforeColon);
        alternate = ctx.missing(":");
    }
    return { kind: "Conditional", start: test.start, end: alternate.end, test, consequent, alternate };
}

interface Operator {
    level: number;
    name: BinaryOperator | AssignmentOperator;
    compound: boolean;
    /** The offset after the operator. */
    end: number;
}

function op(level: number, name: BinaryOperator, end: number): Operator {
    return { level, name, compound: false, end };
}

function compoundOp(level: number, name: AssignmentOperator, end: number): Operator {
    return { level, name, compound: true, end };
}

/** The binary or compound-assignment operator at the cursor (03 §2.7, §3, §5.6). */
function matchOperator(ctx: ParserContext, flags: number): Operator | undefined {
    const p = ctx.pos;
    const c = code(ctx, p);
    const c1 = code(ctx, p + 1);
    switch (c) {
        case 61: // =
            if (c1 !== 61) {
                return undefined;
            }
            return code(ctx, p + 2) === 61 ? op(COMPARE, "STRICT_EQ", p + 3) : op(COMPARE, "EQ", p + 2);
        case 33: // !
            if (c1 !== 61) {
                return undefined;
            }
            return code(ctx, p + 2) === 61 ? op(COMPARE, "STRICT_NEQ", p + 3) : op(COMPARE, "NEQ", p + 2);
        case 60: // <, but not </
            if (c1 === 62) {
                return op(COMPARE, "NEQ", p + 2);
            }
            if (c1 === 61) {
                return op(COMPARE, "LTE", p + 2);
            }
            return c1 === 47 ? undefined : op(COMPARE, "LT", p + 1);
        case 62: // >
            if ((flags & TAG_END) !== 0) {
                return undefined;
            }
            return c1 === 61 ? op(COMPARE, "GTE", p + 2) : op(COMPARE, "GT", p + 1);
        case 38: // &
            if (c1 === 38) {
                return op(AND, "AND", p + 2);
            }
            return c1 === 61 ? compoundOp(CONCAT, "CONCAT_ASSIGN", p + 2) : op(CONCAT, "CONCAT", p + 1);
        case 124: // |
            return c1 === 124 ? op(OR, "OR", p + 2) : undefined;
        case 43: // +
            if (c1 === 43) {
                return undefined;
            }
            return c1 === 61 ? compoundOp(ADD, "PLUS_ASSIGN", p + 2) : op(ADD, "PLUS", p + 1);
        case 45: // -
            if (c1 === 45) {
                return undefined;
            }
            return c1 === 61 ? compoundOp(ADD, "MINUS_ASSIGN", p + 2) : op(ADD, "MINUS", p + 1);
        case 42: // *
            return c1 === 61 ? compoundOp(MULTIPLY, "MULTIPLY_ASSIGN", p + 2) : op(MULTIPLY, "MULTIPLY", p + 1);
        case 47: // /, but not />, nor / > in a tag (01 §4.7)
            if (c1 === 62 || ((flags & TAG_END) !== 0 && code(ctx, rawSpace(ctx, p + 1)) === 62)) {
                return undefined;
            }
            return c1 === 61 ? compoundOp(MULTIPLY, "DIVIDE_ASSIGN", p + 2) : op(MULTIPLY, "DIVIDE", p + 1);
        case 92: // \
            return c1 === 61 ? compoundOp(MULTIPLY, "INTDIV_ASSIGN", p + 2) : op(MULTIPLY, "INTDIV", p + 1);
        case 37: // %
            return c1 === 61 ? compoundOp(MOD, "MODULUS_ASSIGN", p + 2) : op(MOD, "MODULUS", p + 1);
        case 94: // ^
            return op(POWER, "EXPONENT", p + 1);
        default:
            return isLetter(c) ? matchWordOperator(ctx, p) : undefined;
    }
}

/** Letter-boundary word operators: a digit or `$` may follow them (03 §5.6). */
const LETTER_WORDS: readonly [string, number, BinaryOperator][] = [
    ["and", AND, "AND"],
    ["or", OR, "OR"],
    ["xor", XOR, "XOR"],
    ["eqv", EQV, "EQV"],
    ["imp", IMP, "IMP"],
    ["exp", POWER, "EXPONENT"],
];

/** Single comparison words: no identifier character may follow them. */
const COMPARE_WORDS: readonly [string, BinaryOperator][] = [
    ["eq", "EQ"],
    ["equal", "EQ"],
    ["neq", "NEQ"],
    ["gt", "GT"],
    ["gte", "GTE"],
    ["ge", "GTE"],
    ["lt", "LT"],
    ["lte", "LTE"],
    ["le", "LTE"],
    ["contains", "CONTAINS"],
    ["ct", "CONTAINS"],
    ["nct", "NOT_CONTAINS"],
];

function matchWordOperator(ctx: ParserContext, p: number): Operator | undefined {
    for (const [w, level, name] of LETTER_WORDS) {
        const e = word(ctx, p, w, true);
        if (e >= 0) {
            return op(level, name, e);
        }
    }
    const mod = word(ctx, p, "mod", true);
    if (mod >= 0) {
        if (code(ctx, mod) === 61 && code(ctx, mod + 1) !== 61) {
            return compoundOp(MOD, "MODULUS_ASSIGN", mod + 1);
        }
        return op(MOD, "MODULUS", mod);
    }
    for (const [w, name] of COMPARE_WORDS) {
        const e = word(ctx, p, w, false);
        if (e >= 0) {
            return op(COMPARE, name, e);
        }
    }
    const is = word(ctx, p, "is", false);
    if (is >= 0) {
        const not = spacedWord(ctx, is, "not");
        return not >= 0 ? op(COMPARE, "NEQ", not) : op(COMPARE, "EQ", is);
    }
    const notEqual = spacedWord(ctx, word(ctx, p, "not", false), "equal");
    if (notEqual >= 0) {
        return op(COMPARE, "NEQ", notEqual);
    }
    for (const [w, strict, loose] of [
        ["greater", "GT", "GTE"],
        ["less", "LT", "LTE"],
    ] as const) {
        const than = spacedWord(ctx, word(ctx, p, w, false), "than");
        if (than >= 0) {
            const orEqualTo = spacedWord(ctx, spacedWord(ctx, spacedWord(ctx, than, "or"), "equal"), "to");
            return orEqualTo >= 0 ? op(COMPARE, loose, orEqualTo) : op(COMPARE, strict, than);
        }
    }
    const contain = spacedWord(ctx, spacedWord(ctx, word(ctx, p, "does", false), "not"), "contain");
    return contain >= 0 ? op(COMPARE, "NOT_CONTAINS", contain) : undefined;
}

/** Left sides of a compound assignment that Lucee rejects (probed, 03 §5.13). */
function isBadCompoundTarget(node: Expression): boolean {
    return node.kind === "Binary" || node.kind === "StringLiteral" || node.kind === "NumberLiteral";
}

/**
 * Levels 3 to 14 by precedence climbing, all left associative. A compound assignment sits at
 * the level of its operator and takes the operand to its left there (03 §5.13).
 */
function parseBinary(ctx: ParserContext, flags: number, minLevel: number): Expression {
    let left = parseUnary(ctx, flags, minLevel);
    for (;;) {
        const mark = ctx.mark();
        ctx.skipTrivia("script");
        const found = matchOperator(ctx, flags);
        if (!found || found.level < minLevel) {
            ctx.reset(mark);
            return left;
        }
        const opStart = ctx.pos;
        takeOperator(ctx, found.end);
        if (found.compound) {
            if (isBadCompoundTarget(left)) {
                const written = ctx.text.slice(opStart, ctx.pos);
                ctx.error("unexpected", `the left side of "${written}" is not a variable`, opStart, ctx.pos);
            }
            ctx.skipTrivia("script");
            const value = parseAssignment(ctx, flags);
            const operator = found.name as AssignmentOperator;
            left = { kind: "Assignment", start: left.start, end: value.end, operator, target: left, value };
            continue;
        }
        ctx.skipTrivia("script");
        const right = parseBinary(ctx, flags, found.level + 1);
        const operator = found.name as BinaryOperator;
        left = { kind: "Binary", start: left.start, end: right.end, operator, left, right };
    }
}

/** `!` / `not` (level 8, where the level allows it), a sign (16) and a postfix `++` (15). */
function parseUnary(ctx: ParserContext, flags: number, minLevel: number): Expression {
    const start = ctx.pos;
    const c = code(ctx, start);
    const bang = c === 33 && code(ctx, start + 1) !== 61;
    if (minLevel <= NOT && (bang || word(ctx, start, "not", true) >= 0)) {
        ctx.take("operator", bang ? 1 : 3);
        ctx.skipTrivia("script");
        let operand: Expression;
        if (ctx.enter()) {
            operand = parseBinary(ctx, flags, NOT);
            ctx.leave();
        } else {
            operand = skipTooDeep(ctx, flags);
        }
        return { kind: "Unary", start, end: operand.end, operator: "NOT", operand };
    }
    let operand: Expression;
    if (c === 45 || c === 43) {
        // Exactly one sign or pre-increment, whose operand is a primary (03 §5.4).
        const double = code(ctx, start + 1) === c;
        ctx.take("operator", double ? 2 : 1);
        ctx.skipTrivia("script");
        const primary = parsePrimary(ctx, flags);
        operand = double
            ? {
                  kind: "Update",
                  start,
                  end: primary.end,
                  operator: c === 43 ? "++" : "--",
                  prefix: true,
                  operand: primary,
              }
            : { kind: "Unary", start, end: primary.end, operator: c === 43 ? "PLUS" : "NEGATE", operand: primary };
    } else {
        operand = parsePrimary(ctx, flags);
        if (operand.kind === "Missing") {
            return operand;
        }
    }
    // At most one postfix `++` / `--`, with whitespace before it allowed (03 §5.5).
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    const p = code(ctx, ctx.pos);
    if ((p === 43 || p === 45) && code(ctx, ctx.pos + 1) === p) {
        ctx.take("operator", 2);
        return { kind: "Update", start, end: ctx.pos, operator: p === 43 ? "++" : "--", prefix: false, operand };
    }
    ctx.reset(mark);
    return operand;
}

// Primaries

/** A primary with its member chain (level 17), in the dispatch order of 03 §5.1. */
function parsePrimary(ctx: ParserContext, flags: number): Expression {
    const c = code(ctx, ctx.pos);
    if (c === 34 || c === 39) {
        return parseChain(ctx, flags, parseString(ctx, flags), false);
    }
    if (isDigit(c) || c === 46) {
        return parseChain(ctx, flags, parseNumber(ctx), false);
    }
    if (c === 40) {
        return parseParenOrArrow(ctx, flags);
    }
    if (c === 91) {
        return parseChain(ctx, flags, parseArray(ctx, flags), false);
    }
    if (c === 123) {
        return parseChain(ctx, flags, parseStructOrBlock(ctx, flags), false);
    }
    if (c === 35 && (flags & HASH_END) === 0) {
        return parseHash(ctx, flags);
    }
    if (c >= 0 && isIdentifierStart(c)) {
        return parseName(ctx, flags);
    }
    return ctx.missing("expression");
}

/** `1`, `.5`, `5.`, `1e3`, `1.5e-3` (03 §2.4). */
function parseNumber(ctx: ParserContext): Expression {
    const start = ctx.pos;
    let i = start;
    while (isDigit(code(ctx, i))) {
        i++;
    }
    let dot = false;
    let fraction = 0;
    if (code(ctx, i) === 46) {
        dot = true;
        i++;
        while (isDigit(code(ctx, i))) {
            i++;
            fraction++;
        }
    }
    const e = code(ctx, i);
    if ((!dot || fraction > 0) && (e === 101 || e === 69)) {
        let j = i + 1;
        const sign = code(ctx, j);
        if (sign === 43 || sign === 45) {
            j++;
        }
        if (isDigit(code(ctx, j))) {
            while (isDigit(code(ctx, j))) {
                j++;
            }
            i = j;
        }
    }
    ctx.take("number", i - start);
    return { kind: "NumberLiteral", start, end: ctx.pos, raw: ctx.text.slice(start, ctx.pos) };
}

/** True when a name starts at `i` and a `quote` (a char code) follows it directly. */
function nameThenQuote(ctx: ParserContext, i: number, quote: number): boolean {
    let j = i;
    while (j < ctx.end && isIdentifierPart(ctx.text.charCodeAt(j))) {
        j++;
    }
    return j > i && code(ctx, j) === quote;
}

/**
 * The last line found by `lineEndAt()`, in the whole text: `[from, to)` has no line break, and
 * `to` is a line break or the end of the text.
 */
const lines = new WeakMap<ParserContext, { from: number; to: number }>();

/**
 * The offset of the first line break at or after `i`, or the region end. The line end is found
 * in the whole text, whatever the region, and cached, so a parse that asks along a long line
 * scans it once, even when tag islands narrow the region again and again along it.
 */
function lineEndAt(ctx: ParserContext, i: number): number {
    const text = ctx.text;
    const known = lines.get(ctx);
    let lineEnd: number;
    if (known && i >= known.from && i <= known.to) {
        lineEnd = known.to;
    } else {
        // From before the known line, the scan stops where it starts: no line break up to there
        // means the same line, so its end is known.
        const before = known !== undefined && known.from > i;
        const stop = before ? known.from : text.length;
        let j = i;
        while (j < stop && !isLineBreak(text.charCodeAt(j))) {
            j++;
        }
        lineEnd = before && j === stop ? known.to : j;
        lines.set(ctx, { from: i, to: lineEnd });
    }
    return Math.min(lineEnd, ctx.end);
}

/** Takes literal string text up to the next lone `#` or closing quote, unescaping doubles. */
function stringText(ctx: ParserContext, quote: number): StringText | undefined {
    const text = ctx.text;
    const start = ctx.pos;
    let i = start;
    let value = "";
    let from = start;
    while (i < ctx.end) {
        const c = text.charCodeAt(i);
        if (c === quote || c === 35) {
            if (code(ctx, i + 1) !== c) {
                break;
            }
            value += text.slice(from, i + 1);
            i += 2;
            from = i;
        } else {
            i++;
        }
    }
    if (i === start) {
        return undefined;
    }
    value += text.slice(from, i);
    ctx.take("stringText", i - start);
    return { kind: "StringText", start, end: ctx.pos, value };
}

/**
 * A quoted string with `#…#` interpolations (03 §6). A closed string may span lines. An unclosed
 * one gives one error and ends at the line break, or in a tag attribute at the region's end.
 */
function parseString(ctx: ParserContext, flags: number): StringLiteral {
    const start = ctx.pos;
    const quote = ctx.text.charCodeAt(start);
    const node: StringLiteral = {
        kind: "StringLiteral",
        start,
        end: start,
        quote: quote === 34 ? '"' : "'",
        parts: [],
    };
    // When a broken interpolation hides the closing quote (`"#a b"`), a quote later on the line
    // (anywhere, in a tag attribute) still closes the string; the interpolation gets the error.
    const close = stringEnd(ctx, start);
    let closed = close >= 0 || plainStringEnd(ctx, start) >= 0;
    const lineEnd = lineEndAt(ctx, start);
    // Recovery from a missing or extra quote, which swaps what is string and what is code for
    // the rest of the file: a string that goes past its line is kept to its line when it starts
    // right after an error, or when its closing quote is followed, with no space, by a name and
    // another quote of its kind (`"abc;⏎y = "def";`: text that was inside a string). Valid code
    // does neither (docs/parser/deviations.md).
    const cascade = close > lineEnd && (ctx.errorPending || nameThenQuote(ctx, close + 1, quote));
    if (cascade) {
        closed = false;
    }
    ctx.take("stringQuote", 1);
    if (!closed) {
        let limit = ctx.end;
        if (cascade || !ctx.flags.inTagAttribute) {
            limit = lineEnd;
        }
        if (limit > ctx.pos) {
            const textStart = ctx.pos;
            const q = String.fromCharCode(quote);
            const value = ctx.text
                .slice(textStart, limit)
                .split(q + q)
                .join(q)
                .split("##")
                .join("#");
            ctx.take("stringText", limit - textStart);
            node.parts.push({ kind: "StringText", start: textStart, end: ctx.pos, value });
        }
        ctx.error("unclosed", "unclosed string", start, start + 1);
        node.end = ctx.pos;
        return node;
    }
    while (!ctx.eof) {
        const text = stringText(ctx, quote);
        if (text) {
            node.parts.push(text);
        }
        const c = code(ctx, ctx.pos);
        if (c === quote) {
            ctx.take("stringQuote", 1);
            break;
        }
        if (c === 35) {
            node.parts.push(parseInterpolation(ctx, flags, quote));
        }
    }
    node.end = ctx.pos;
    return node;
}

/** `#expression#` in a string; the tag end stays what it is outside the string (03 §6.2). */
function parseInterpolation(ctx: ParserContext, flags: number, quote: number): Interpolation {
    const start = ctx.pos;
    ctx.take("hash", 1);
    ctx.skipTrivia("script");
    const expression = parseAssignment(ctx, (flags & TAG_END) | HASH_END | IN_HASH);
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    if (code(ctx, ctx.pos) !== 35) {
        ctx.reset(mark);
        ctx.error("expected", 'expected "#"', ctx.pos, ctx.pos);
        ctx.recover((r) => code(r, r.pos) === 35 || code(r, r.pos) === quote);
    }
    if (code(ctx, ctx.pos) === 35) {
        ctx.take("hash", 1);
    }
    return { kind: "Interpolation", start, end: ctx.pos, expression };
}

/** `#expression#` in expression position is the expression; `>` is an operator inside (03 §5.21). */
function parseHash(ctx: ParserContext, flags: number): Expression {
    ctx.take("hash", 1);
    ctx.skipTrivia("script");
    const expression = parseAssignment(ctx, (flags & ~(TAG_END | NO_LISTENER)) | HASH_END | IN_HASH);
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    if (ctx.peek() === "#") {
        ctx.take("hash", 1);
    } else {
        ctx.reset(mark);
        ctx.error("expected", 'expected "#"', ctx.pos, ctx.pos);
    }
    return expression;
}

/** True when `=>` is at `i`, inside the region. */
function atArrow(ctx: ParserContext, i: number): boolean {
    return code(ctx, i) === 61 && code(ctx, i + 1) === 62;
}

/** `(…)`: an arrow function when `=>` follows the closing `)`, else a parenthesised expression. */
function parseParenOrArrow(ctx: ParserContext, flags: number): Expression {
    const start = ctx.pos;
    const close = parenEnd(ctx, start);
    if (close >= 0 && atArrow(ctx, rawSpace(ctx, close + 1))) {
        return parseArrow(ctx, flags, start, parseParameters(ctx, close));
    }
    ctx.take("punctuation", 1);
    ctx.skipTrivia("script");
    const expression = parseAssignment(ctx, inner(flags));
    closeBracket(ctx, flags, 41, start);
    return parseChain(ctx, flags, { kind: "Paren", start, end: ctx.pos, expression }, false);
}

/** The parameters of an arrow function, from `(` to the `)` at `close`. */
function parseParameters(ctx: ParserContext, close: number): Parameter[] {
    const params: Parameter[] = [];
    ctx.take("punctuation", 1);
    ctx.skipTrivia("script");
    while (ctx.pos < close) {
        params.push(parseParameter(ctx));
        ctx.skipTrivia("script");
        if (ctx.pos < close && ctx.peek() !== ",") {
            ctx.recover((r) => r.pos >= close || r.peek() === ",", { atLeastOne: true });
        }
        if (ctx.pos < close && ctx.peek() === ",") {
            ctx.take("punctuation", 1);
            ctx.skipTrivia("script");
        }
    }
    if (ctx.peek() === ")") {
        ctx.take("punctuation", 1);
    }
    return params;
}

/** The length of a type name at `i`: dotted names and an optional `[]`, without spaces. */
function typeNameLength(ctx: ParserContext, i: number): number {
    let j = i;
    while (isIdentifierStart(code(ctx, j))) {
        j++;
        while (j < ctx.end && isIdentifierPart(ctx.text.charCodeAt(j))) {
            j++;
        }
        if (code(ctx, j) !== 46 || !isIdentifierStart(code(ctx, j + 1))) {
            break;
        }
        j++;
    }
    if (j > i && code(ctx, j) === 91 && code(ctx, j + 1) === 93) {
        j += 2;
    }
    return j - i;
}

/** `[required] [type] name [= default]`, as in closures (03 §5.14). */
function parseParameter(ctx: ParserContext): Parameter {
    const start = ctx.pos;
    let required = false;
    const afterRequired = word(ctx, start, "required", false);
    if (afterRequired >= 0 && isIdentifierStart(code(ctx, triviaEnd(ctx, afterRequired)))) {
        ctx.take("keyword", afterRequired - start);
        ctx.skipTrivia("script");
        required = true;
    }
    let type: TypeName | undefined;
    const typeLength = typeNameLength(ctx, ctx.pos);
    if (typeLength > 0 && isIdentifierStart(code(ctx, triviaEnd(ctx, ctx.pos + typeLength)))) {
        const typeStart = ctx.pos;
        ctx.take("identifier", typeLength);
        type = { kind: "TypeName", start: typeStart, end: ctx.pos, text: ctx.text.slice(typeStart, ctx.pos) };
        ctx.skipTrivia("script");
    }
    const nameLength = ctx.identifierLength();
    const name = nameLength > 0 ? identifier(ctx, nameLength) : ctx.missing("parameter name");
    const node: Parameter = { kind: "Parameter", start, end: ctx.pos, name, required, attributes: [] };
    if (type) {
        node.type = type;
    }
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    const c = ctx.peek();
    if ((c === "=" && ctx.peek(1) !== "=") || (c === ":" && ctx.peek(1) !== ":")) {
        ctx.take(c === "=" ? "operator" : "punctuation", 1);
        ctx.skipTrivia("script");
        node.default = parseAssignment(ctx, 0);
        node.end = ctx.pos;
    } else {
        ctx.reset(mark);
    }
    return node;
}

/** `=>` and the body of an arrow function whose parameters are read (03 §5.15). */
function parseArrow(ctx: ParserContext, flags: number, start: number, params: Parameter[]): Expression {
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    if (!ctx.at("=>")) {
        ctx.reset(mark);
        const missing = ctx.missing("=>");
        return { kind: "ArrowFunction", start, end: ctx.pos, params, body: missing };
    }
    ctx.take("operator", 2);
    ctx.skipTrivia("script");
    const c = ctx.peek();
    let body: Block | Expression;
    if (c === "{") {
        // A function body, as for closures: doc comments inside aren't attached to declarations.
        body = ctx.withFlags({ inFunction: true }, () => parseBlock(ctx));
    } else if (ctx.eof || c === ";" || c === ")" || c === "," || c === "}" || c === "]" || ctx.at("</")) {
        body = { kind: "Block", start: ctx.pos, end: ctx.pos, body: [] };
    } else {
        const afterReturn = word(ctx, ctx.pos, "return", false);
        if (afterReturn >= 0 && isRawSpace(code(ctx, afterReturn))) {
            ctx.take("keyword", 6);
            ctx.skipTrivia("script");
        }
        body = parseAssignment(ctx, flags);
    }
    const node: ArrowFunction = { kind: "ArrowFunction", start, end: body.end, params, body };
    if (body.kind === "Block") {
        // `(x) => { … }(1)` calls the lambda, as Lucee calls any complete expression followed by
        // `(` on its line (03 §5.11, immediate calls).
        const after = ctx.mark();
        const { newline } = ctx.skipTrivia("script");
        const paren = !newline && ctx.peek() === "(";
        ctx.reset(after);
        if (paren) {
            return parseChain(ctx, flags, node, false);
        }
    }
    return node;
}

/** A primary that starts with a name: literals, closures, lambdas, `new`, prefixes, variables. */
function parseName(ctx: ParserContext, flags: number): Expression {
    const start = ctx.pos;
    const length = ctx.identifierLength();
    const after = start + length;
    if (atArrow(ctx, rawSpace(ctx, after))) {
        const name = identifier(ctx, length);
        const param: Parameter = { kind: "Parameter", start, end: name.end, name, required: false, attributes: [] };
        return parseArrow(ctx, flags, start, [param]);
    }
    const lower = length <= 8 ? ctx.text.slice(start, after).toLowerCase() : "";
    switch (lower) {
        case "true":
        case "false":
            ctx.take("keyword", length);
            return parseChain(
                ctx,
                flags,
                { kind: "BooleanLiteral", start, end: ctx.pos, value: lower === "true" },
                false,
            );
        case "null": {
            const next = code(ctx, triviaEnd(ctx, after));
            if (next !== 46 && next !== 91) {
                ctx.take("keyword", length);
                return parseChain(ctx, flags, { kind: "NullLiteral", start, end: ctx.pos }, false);
            }
            break;
        }
        case "var":
            // `var x = 1` in an expression declares a local variable (02 §4.3).
            if (isRawSpace(code(ctx, after)) && isIdentifierStart(code(ctx, triviaEnd(ctx, after)))) {
                ctx.take("keyword", length);
                ctx.skipTrivia("script");
                const declared = parseAssignment(ctx, flags);
                const node: VarExpression =
                    declared.kind === "Assignment" && declared.operator === "ASSIGN"
                        ? {
                              kind: "VarExpression",
                              start,
                              end: declared.end,
                              target: declared.target,
                              value: declared.value,
                          }
                        : { kind: "VarExpression", start, end: declared.end, target: declared };
                return node;
            }
            break;
        case "function":
            if (code(ctx, triviaEnd(ctx, after)) === 40) {
                ctx.take("keyword", length);
                return parseChain(ctx, flags, parseFunctionRest(ctx, start), false);
            }
            break;
        case "new": {
            const node = parseNew(ctx, flags);
            if (node) {
                return parseChain(ctx, flags, node, false);
            }
            break;
        }
        case "java":
        case "class":
        case "cfml":
        case "cfc": {
            const node = parsePrefixedStatic(ctx, flags, lower === "java" || lower === "class" ? "java" : "cfml");
            if (node) {
                return parseChain(ctx, flags, node, true);
            }
            break;
        }
        default:
            break;
    }
    return parseChain(ctx, flags, identifier(ctx, length), true);
}

/** The end of a `java:` / `class:` / `cfml:` / `cfc:` prefix word at `i` (no space before `:`), or -1. */
function prefixEnd(ctx: ParserContext, i: number): number {
    for (const w of ["java", "class", "cfml", "cfc"]) {
        const e = word(ctx, i, w, false);
        if (e >= 0 && code(ctx, e) === 58 && code(ctx, e + 1) !== 58) {
            return e;
        }
    }
    return -1;
}

/** A component path, dotted member names (03 §5.10, §5.17); consumes nothing when there is none. */
function parsePath(ctx: ParserContext): Expression | undefined {
    const length = memberNameLength(ctx, ctx.pos);
    if (length === 0) {
        return undefined;
    }
    let node: Expression = identifier(ctx, length);
    for (;;) {
        const mark = ctx.mark();
        ctx.skipTrivia("script");
        if (ctx.peek() !== ".") {
            ctx.reset(mark);
            return node;
        }
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        const next = memberNameLength(ctx, ctx.pos);
        if (next === 0) {
            ctx.reset(mark);
            return node;
        }
        const property = identifier(ctx, next);
        node = { kind: "Member", start: node.start, end: property.end, object: node, property, optional: false };
    }
}

/**
 * `new Path(args)`, `new java:Path(args)`, `new "path"(args)` or `new component { … }` at the
 * cursor. Returns undefined, having consumed nothing, when `new` is a variable (03 §5.17).
 */
function parseNew(ctx: ParserContext, flags: number): New | undefined {
    const start = ctx.pos;
    const space = rawSpace(ctx, start + 3);
    const componentEnd = space > start + 3 ? word(ctx, space, "component", false) : -1;
    if (componentEnd >= 0) {
        const next = code(ctx, componentEnd);
        if ((isRawSpace(next) || next === 123) && code(ctx, triviaEnd(ctx, componentEnd)) !== 40) {
            ctx.take("keyword", 3);
            ctx.skipTrivia("script");
            const target = identifier(ctx, 9, "keyword");
            const component = parseComponentBody(ctx, ctx.pos);
            return { kind: "New", start, end: ctx.pos, target, arguments: [], component };
        }
    }
    const mark = ctx.mark();
    ctx.take("keyword", 3);
    ctx.skipTrivia("script");
    let prefix: "java" | "cfml" | undefined;
    const e = prefixEnd(ctx, ctx.pos);
    if (e >= 0) {
        const w = ctx.text.slice(ctx.pos, e).toLowerCase();
        prefix = w === "java" || w === "class" ? "java" : "cfml";
        ctx.take("keyword", e - ctx.pos);
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
    }
    const c = code(ctx, ctx.pos);
    const target = c === 34 || c === 39 ? parseString(ctx, flags) : parsePath(ctx);
    if (target) {
        ctx.skipTrivia("script");
    }
    if (!target || ctx.peek() !== "(") {
        ctx.reset(mark);
        return undefined;
    }
    const node: New = { kind: "New", start, end: start, target, arguments: parseArguments(ctx, flags) };
    if (prefix) {
        node.prefix = prefix;
    }
    node.end = ctx.pos;
    parseListener(ctx, flags, node);
    return node;
}

/** `java:a.b.C::member`. Returns undefined, having consumed nothing, unless `::` follows the path. */
function parsePrefixedStatic(ctx: ParserContext, flags: number, prefix: "java" | "cfml"): Expression | undefined {
    const start = ctx.pos;
    const mark = ctx.mark();
    ctx.take("keyword", ctx.identifierLength());
    ctx.skipTrivia("script");
    if (ctx.peek() === ":" && ctx.peek(1) !== ":") {
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        const path = parsePath(ctx);
        if (path) {
            ctx.skipTrivia("script");
            if (ctx.at("::")) {
                return parseStaticMember(ctx, flags, path, start, prefix);
            }
        }
    }
    ctx.reset(mark);
    return undefined;
}

/** `::member` or `::[index]` after `object`, which started at `start`; the cursor is at `::`. */
function parseStaticMember(
    ctx: ParserContext,
    flags: number,
    object: Expression,
    start: number,
    prefix?: "java" | "cfml",
): Expression {
    ctx.take("punctuation", 2);
    ctx.skipTrivia("script");
    if (ctx.peek() === "[") {
        const open = ctx.pos;
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        const index = parseAssignment(ctx, inner(flags));
        closeBracket(ctx, flags, 93, open);
        return { kind: "Index", start, end: ctx.pos, object, index, optional: false, static: true };
    }
    const member = memberName(ctx);
    const node: StaticAccess = { kind: "StaticAccess", start, end: member.end, object, member };
    if (prefix) {
        node.prefix = prefix;
    }
    return node;
}

/** Callees that a `(` on the next line still calls: names and member names (probed, 03 §5.11). */
function isNamed(node: Expression): boolean {
    return (
        node.kind === "Identifier" || node.kind === "Member" || node.kind === "Index" || node.kind === "StaticAccess"
    );
}

/**
 * The member chain after a primary: `.name`, `?.name`, `[index]`, calls with their function
 * listeners, and `::` after a variable (`dynamic`). A call of anything but a name (an immediate
 * call) needs its `(` on the same line.
 */
function parseChain(ctx: ParserContext, flags: number, node: Expression, dynamic: boolean): Expression {
    for (;;) {
        const mark = ctx.mark();
        const { newline } = ctx.skipTrivia("script");
        const c = code(ctx, ctx.pos);
        if (c === 46) {
            ctx.take("punctuation", 1);
            ctx.skipTrivia("script");
            const property = memberName(ctx);
            node = { kind: "Member", start: node.start, end: property.end, object: node, property, optional: false };
            continue;
        }
        if (c === 63) {
            // `?.name`, but `? .5` (space, dot, digit) is a ternary (deviation, 03 §8 Q5).
            const dot = triviaEnd(ctx, ctx.pos + 1);
            if (code(ctx, dot) === 46 && !(dot > ctx.pos + 1 && isDigit(code(ctx, dot + 1)))) {
                ctx.take("punctuation", 1);
                ctx.skipTrivia("script");
                ctx.take("punctuation", 1);
                ctx.skipTrivia("script");
                const property = memberName(ctx);
                node = { kind: "Member", start: node.start, end: property.end, object: node, property, optional: true };
                continue;
            }
        } else if (c === 91) {
            const open = ctx.pos;
            ctx.take("punctuation", 1);
            ctx.skipTrivia("script");
            const index = parseAssignment(ctx, inner(flags));
            closeBracket(ctx, flags, 93, open);
            node = { kind: "Index", start: node.start, end: ctx.pos, object: node, index, optional: false };
            continue;
        } else if (c === 40 && (!newline || isNamed(node))) {
            node = parseCall(ctx, flags, node);
            continue;
        } else if (
            c === 58 &&
            code(ctx, ctx.pos + 1) === 58 &&
            dynamic &&
            (node.kind === "Identifier" || node.kind === "Member")
        ) {
            node = parseStaticMember(ctx, flags, node, node.start);
            continue;
        }
        ctx.reset(mark);
        return node;
    }
}

/** `callee(arguments)` and a function listener `: listener` after it (03 §5.11). */
function parseCall(ctx: ParserContext, flags: number, callee: Expression): Call {
    const call: Call = { kind: "Call", start: callee.start, end: callee.end, callee, arguments: [] };
    call.arguments = parseArguments(ctx, flags);
    call.end = ctx.pos;
    parseListener(ctx, flags, call);
    return call;
}

/** A function listener `: listener` after a call or `new X(…)` (03 §5.11), into `node`. */
function parseListener(ctx: ParserContext, flags: number, node: Call | New): void {
    if ((flags & NO_LISTENER) !== 0) {
        return;
    }
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    if (ctx.peek() === ":" && ctx.peek(1) !== ":") {
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        node.listener = parseAssignment(ctx, flags);
        node.end = ctx.pos;
    } else {
        ctx.reset(mark);
    }
}

// Lists: arguments, array and struct literals

interface Entry {
    start: number;
    end: number;
    key?: Expression;
    separator?: "=" | ":";
    value: Expression;
}

/** An argument or literal element: `value`, `key = value` or `key: value` (03 §5.11, §5.18). */
function parseEntry(ctx: ParserContext, flags: number): Entry {
    const start = ctx.pos;
    const first = parseAssignment(ctx, flags);
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    if (ctx.peek() === ":" && ctx.peek(1) !== ":") {
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        const value = parseAssignment(ctx, flags);
        return { start, end: ctx.pos, key: first, separator: ":", value };
    }
    ctx.reset(mark);
    if (first.kind === "Assignment" && first.operator === "ASSIGN") {
        return { start, end: ctx.pos, key: first.target, separator: "=", value: first.value };
    }
    return { start, end: ctx.pos, value: first };
}

/**
 * The entries of a bracketed list, from the opening bracket at the cursor to `close` (a char
 * code). Recovers from junk and a missing comma; an unclosed list ends at the caller's stop.
 */
function parseList(ctx: ParserContext, flags: number, close: number, trailingComma: boolean): Entry[] {
    const entries: Entry[] = [];
    // A list takes more stack frames per level than other nestings, so it counts as a level
    // of its own (its elements add another).
    if (!ctx.enter()) {
        skipTooDeep(ctx, flags);
        return entries;
    }
    parseEntries(ctx, flags, close, trailingComma, entries);
    ctx.leave();
    return entries;
}

function parseEntries(
    ctx: ParserContext,
    flags: number,
    close: number,
    trailingComma: boolean,
    entries: Entry[],
): void {
    const open = ctx.pos;
    const innerFlags = inner(flags);
    ctx.take("punctuation", 1);
    const afterOpen = ctx.mark();
    ctx.skipTrivia("script");
    if (code(ctx, ctx.pos) === close) {
        ctx.take("punctuation", 1);
        return;
    }
    // Before an element, `#` starts a nested `#…#` rather than ending an unclosed list.
    if (atBracketStop(ctx, flags & ~IN_HASH, close)) {
        ctx.reset(afterOpen);
        unclosed(ctx, open);
        return;
    }
    for (;;) {
        entries.push(parseEntry(ctx, innerFlags));
        for (;;) {
            const mark = ctx.mark();
            ctx.skipTrivia("script");
            const c = code(ctx, ctx.pos);
            if (c === 44) {
                ctx.take("punctuation", 1);
                const afterComma = ctx.mark();
                ctx.skipTrivia("script");
                if (code(ctx, ctx.pos) === close) {
                    if (!trailingComma) {
                        ctx.error("expected", "expected expression", ctx.pos, ctx.pos);
                    }
                    ctx.take("punctuation", 1);
                    return;
                }
                if (atBracketStop(ctx, flags & ~IN_HASH, close)) {
                    ctx.reset(afterComma);
                    unclosed(ctx, open);
                    return;
                }
                break;
            }
            if (c === close) {
                ctx.take("punctuation", 1);
                return;
            }
            if (atBracketStop(ctx, flags, close)) {
                ctx.reset(mark);
                unclosed(ctx, open);
                return;
            }
            if (canStartExpression(ctx)) {
                // A missing `,` at the start of a line, after an error or before a statement,
                // is more likely a missing closer: end the list there (recovery).
                if (lineEndAt(ctx, mark.pos) < ctx.pos && (ctx.errorPending || atStatementStart(ctx))) {
                    ctx.reset(mark);
                    unclosed(ctx, open);
                    return;
                }
                ctx.error("expected", 'expected ","', ctx.pos, ctx.pos);
                break;
            }
            ctx.recover(
                (r) => {
                    const k = code(r, r.pos);
                    return k === 44 || k === close || atBracketStop(r, flags, close);
                },
                { atLeastOne: true },
            );
        }
    }
}

function parseArguments(ctx: ParserContext, flags: number): Argument[] {
    return parseList(ctx, flags, 41, false).map((entry) => {
        const node: Argument = { kind: "Argument", start: entry.start, end: entry.end, value: entry.value };
        if (entry.key && entry.separator) {
            node.name = ctx.text.slice(entry.key.start, entry.key.end);
            node.nameStart = entry.key.start;
            node.separator = entry.separator;
        }
        return node;
    });
}

function toProperty(entry: Entry): StructProperty {
    const node: StructProperty = {
        kind: "StructProperty",
        start: entry.start,
        end: entry.end,
        key: entry.key ?? entry.value,
    };
    if (entry.key && entry.separator) {
        node.separator = entry.separator;
        node.value = entry.value;
    }
    return node;
}

/** `[…]`: an array, or an ordered struct when its first element is named; `[:]` and `[=]`. */
function parseArray(ctx: ParserContext, flags: number): ArrayLiteral | StructLiteral {
    const start = ctx.pos;
    const sign = triviaEnd(ctx, start + 1);
    const s = code(ctx, sign);
    if ((s === 58 || s === 61) && code(ctx, triviaEnd(ctx, sign + 1)) === 93) {
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        ctx.take(s === 61 ? "operator" : "punctuation", 1);
        ctx.skipTrivia("script");
        ctx.take("punctuation", 1);
        return { kind: "StructLiteral", start, end: ctx.pos, ordered: true, properties: [] };
    }
    const entries = parseList(ctx, flags, 93, true);
    const end = ctx.pos;
    if (entries.length > 0 && entries[0].key) {
        for (const entry of entries) {
            if (!entry.key) {
                ctx.error("expected", 'expected ":" or "="', entry.end, entry.end);
            }
        }
        return { kind: "StructLiteral", start, end, ordered: true, properties: entries.map(toProperty) };
    }
    for (const entry of entries) {
        if (entry.key) {
            ctx.error("unexpected", "a named element in an array", entry.start, entry.end);
        }
    }
    return { kind: "ArrayLiteral", start, end, elements: entries.map((entry) => entry.value) };
}

/** `{…}`; a plain name alone is the shorthand `{x}` for `{x: x}` (03 §5.18). */
/** The contexts parsing a `{` both ways in `parseStructOrBlock()`; nested ones don't retry. */
const speculating = new WeakSet<ParserContext>();

/**
 * A struct literal; or, when it gives errors and its first line break comes before its first
 * entry, the statements of a block whose closure header was damaged (`fnction(a) {⏎…}`),
 * whichever reading gives fewer errors. The block is kept as one `ErrorNode` with one error
 * (recovery). Each `{` is tried both ways at most at the outermost level, so this stays linear.
 */
function parseStructOrBlock(ctx: ParserContext, flags: number): Expression {
    if (speculating.has(ctx)) {
        return parseStruct(ctx, flags);
    }
    const start = ctx.pos;
    const mark = ctx.mark();
    speculating.add(ctx);
    try {
        const struct = parseStruct(ctx, flags);
        const structErrors = ctx.errors.length - mark.errors;
        if (structErrors === 0 || lineEndAt(ctx, start) >= triviaEnd(ctx, start + 1)) {
            return struct;
        }
        ctx.reset(mark);
        ctx.error("unexpected", "a block of statements where a value is expected", start, start + 1);
        ctx.withFlags({ inFunction: true }, () => parseBlock(ctx));
        if (ctx.errors.length - mark.errors < structErrors) {
            return { kind: "ErrorNode", start, end: ctx.pos } satisfies ErrorNode;
        }
        ctx.reset(mark);
        return parseStruct(ctx, flags);
    } finally {
        speculating.delete(ctx);
    }
}

function parseStruct(ctx: ParserContext, flags: number): StructLiteral {
    const start = ctx.pos;
    const entries = parseList(ctx, flags, 125, true);
    for (const entry of entries) {
        if (!entry.key && !isShorthandOrBroken(entry.value)) {
            ctx.error("expected", 'expected ":" or "="', entry.end, entry.end);
        }
    }
    return { kind: "StructLiteral", start, end: ctx.pos, ordered: false, properties: entries.map(toProperty) };
}

/** A struct element without a key that gets no error: a plain name, or a piece already reported. */
function isShorthandOrBroken(node: Expression): boolean {
    return node.kind === "Identifier" || node.kind === "Missing" || node.kind === "ErrorNode";
}
