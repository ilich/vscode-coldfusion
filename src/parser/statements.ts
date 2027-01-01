// Script statements and declarations (docs/parser/lucee-behaviour/02-script-statements.md).
//
// A statement is read by trying the rules in Lucee's order (02 §3.2): the first rule whose
// lookahead matches wins, and a rule that declines leaves the cursor where it was. Recovery
// happens only where Lucee raises a hard error (02 §7.1); its synchronisation points are `;`,
// `}` (consumed only by the block that owns it) and a statement keyword at the start of a line.

import type {
    Argument,
    Attribute,
    Block,
    Break,
    Catch,
    ComponentDeclaration,
    Continue,
    DocComment,
    DoWhile,
    EmptyStatement,
    ErrorNode,
    Expression,
    ExpressionStatement,
    For,
    ForIn,
    FunctionDeclaration,
    FunctionExpression,
    Identifier,
    If,
    Import,
    Missing,
    Parameter,
    Return,
    ScriptTag,
    Statement,
    StaticBlock,
    Switch,
    SwitchCase,
    TagIsland,
    Try,
    TypeName,
    UnquotedValue,
    VarStatement,
    While,
} from "./ast";
import { isIdentifierPart, isIdentifierStart, type Mark, type ParserContext } from "./context";
import { parseExpression } from "./expressions";
import type { TagSyntax } from "./tagData";
import { parseTemplate } from "./template";
import { isTrivia, type TokenKind } from "./tokens";

/**
 * The script context of a statement (02 §4.1). It decides where `property`, member modifiers and
 * semicolon-less interface signatures are allowed. A nested block keeps its parent's context.
 */
type Where = "component" | "interface" | "static" | "function" | "other";

/** What ends a statement list besides the end of the region and `</cfscript>`. */
type ListMode = "root" | "block" | "switch";

// Words and tables

/** 02 §4.9: the access words of a function or member. */
const ACCESS = ["private", "package", "public", "remote"];

/** 02 §4.9: the non-access modifiers of a function. */
const FUNCTION_MODIFIERS = ["abstract", "final", "static"];

/** 02 §4.9: function attributes whose `:` is a name/value separator, as `=` is. */
const KNOWN_FUNCTION_ATTRIBUTES = new Set([
    "access",
    "output",
    "returntype",
    "returnformat",
    "roles",
    "securejson",
    "verifyclient",
    "restpath",
    "httpmethod",
    "producer",
    "consumes",
    "description",
    "displayname",
    "hint",
    "modifier",
    "localmode",
    "bufferedoutput",
    "bufferoutput",
    "cachedwithin",
    "type",
]);

/** The attributes of `cfparam` (Lucee docs): a `param` head word with one of these names isn't a head. */
const PARAM_ATTRIBUTES = new Set(["name", "type", "default", "min", "max", "pattern", "maxlength", "delimiter"]);

/** 02 §5.5: core tags with no script form; never tags in script, whatever the table says. */
const NO_SCRIPT_FORM = new Set([
    "authenticate",
    "case",
    "catch",
    "defaultcase",
    "else",
    "elseif",
    "finally",
    "if",
    "property",
    "luceeconfiguration",
    "return",
    "set",
    "static",
    "switch",
    "try",
    "x_",
    "while",
    "formclassic",
    "inputclassic",
    "selectclassic",
    "ajaximport",
    "ajaxproxy",
    "argument",
    "col",
    "div",
    "function",
    "ntauthenticate",
    "object",
    "registry",
    "output",
    "script",
    "servlet",
    "servletparam",
    "table",
]);

/** 02 §5.5: single-attribute tags whose attribute is required (so it may start on the next line). */
const REQUIRED_SINGLE = new Set(["include", "import", "sleep", "forward", "pageencoding"]);

/** Statement keywords that are a synchronisation point at the start of a line. */
const SYNC_KEYWORDS = [
    "if",
    "else",
    "for",
    "while",
    "do",
    "switch",
    "case",
    "default",
    "try",
    "catch",
    "finally",
    "return",
    "function",
    "var",
    "component",
    "interface",
    "property",
    "param",
    "static",
    "public",
    "private",
    "package",
    "remote",
    "import",
    "include",
    "break",
    "continue",
    "throw",
    "abort",
];

// Characters and lookahead. These never move the cursor.

function isWhitespace(c: number): boolean {
    return c === 32 || c === 9 || c === 10 || c === 13;
}

function isLineBreak(c: number): boolean {
    return c === 10 || c === 13;
}

function isDigit(c: number): boolean {
    return c >= 48 && c <= 57;
}

function isLetter(c: number): boolean {
    return (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
}

/** The character code at `i`, or -1 outside the region. */
function code(ctx: ParserContext, i: number): number {
    return i >= ctx.start && i < ctx.end ? ctx.text.charCodeAt(i) : -1;
}

/** The character at `i`, or "" outside the region. */
function char(ctx: ParserContext, i: number): string {
    return i >= ctx.start && i < ctx.end ? ctx.text[i] : "";
}

/** True when the lower-case `s` is at `i`, ignoring ASCII case. */
function textAt(ctx: ParserContext, i: number, s: string): boolean {
    if (i < ctx.start || i + s.length > ctx.end) {
        return false;
    }
    return ctx.text.slice(i, i + s.length).toLowerCase() === s;
}

/** After whitespace (space, tab, CR, LF) from `i`. */
function spacesEnd(ctx: ParserContext, i: number): number {
    while (i < ctx.end && isWhitespace(ctx.text.charCodeAt(i))) {
        i++;
    }
    return i;
}

/** After whitespace and comments from `i`, as `skipTrivia("script")` would skip them. */
function triviaEnd(ctx: ParserContext, i: number): number {
    const { text, end } = ctx;
    for (;;) {
        const c = code(ctx, i);
        if (isWhitespace(c) || c === 0xfeff) {
            i++;
        } else if (c === 47 && char(ctx, i + 1) === "/") {
            while (i < end && !isLineBreak(text.charCodeAt(i))) {
                i++;
            }
        } else if (c === 47 && char(ctx, i + 1) === "*") {
            const close = text.indexOf("*/", i + 2);
            i = close < 0 || close + 2 > end ? end : close + 2;
        } else if (c === 60 && text.startsWith("<!---", i)) {
            let depth = 0;
            while (i < end) {
                if (text.startsWith("<!---", i)) {
                    depth++;
                    i += 5;
                } else if (text.startsWith("--->", i)) {
                    i += 4;
                    if (--depth === 0) {
                        break;
                    }
                } else {
                    i++;
                }
            }
            i = Math.min(i, end);
        } else {
            return i;
        }
    }
}

/** After the identifier at `i` (03 §2.3), or `i`. With `digitStart` it may start with a digit. */
function identifierEnd(ctx: ParserContext, i: number, digitStart = false): number {
    const c = code(ctx, i);
    if (!(isIdentifierStart(c) || (digitStart && isDigit(c)))) {
        return i;
    }
    i++;
    while (i < ctx.end && isIdentifierPart(ctx.text.charCodeAt(i))) {
        i++;
    }
    return i;
}

/** After the tag identifier at `i` (02 §2.1: a letter or `_`, then letters, digits, `_`, `-`, `:`). */
function tagIdentifierEnd(ctx: ParserContext, i: number, colons: boolean): number {
    const c = code(ctx, i);
    if (!(isLetter(c) || c === 95)) {
        return i;
    }
    i++;
    for (;;) {
        const next = code(ctx, i);
        if (isLetter(next) || isDigit(next) || next === 95 || next === 45 || (colons && next === 58)) {
            i++;
        } else {
            return i;
        }
    }
}

/** `word` at `i`, ignoring case, not followed by an identifier character. */
function wordAt(ctx: ParserContext, i: number, word: string): boolean {
    return textAt(ctx, i, word) && !isIdentifierPart(code(ctx, i + word.length));
}

/** `word` at `i` followed by `_ (` (if, while, for, switch, catch). */
function keywordParenAt(ctx: ParserContext, i: number, word: string): boolean {
    return textAt(ctx, i, word) && char(ctx, spacesEnd(ctx, i + word.length)) === "(";
}

/** `word` at `i` followed by `{`, one whitespace character or `/` (do, try, finally). */
function keywordBodyAt(ctx: ParserContext, i: number, word: string): boolean {
    if (!textAt(ctx, i, word)) {
        return false;
    }
    const c = code(ctx, i + word.length);
    return c === 123 || isWhitespace(c) || c === 47;
}

/** `word` at `i` followed by one whitespace character (property, param, var). */
function keywordSpaceAt(ctx: ParserContext, i: number, word: string): boolean {
    return textAt(ctx, i, word) && isWhitespace(code(ctx, i + word.length));
}

/** A declaration name (02 §3.3): where it is and its normalised text. */
interface DeclName {
    start: number;
    end: number;
    text: string;
}

/**
 * Reads a declaration name at `i` (02 §3.3): dotted parts, `[]` and bracketed keys, with
 * whitespace (no comments) between the parts. Undefined when there is none or it fails part-way.
 */
function scanDeclName(ctx: ParserContext, i: number, digitStart = false): DeclName | undefined {
    const { text } = ctx;
    let j = identifierEnd(ctx, i, digitStart);
    if (j === i) {
        return undefined;
    }
    let out = text.slice(i, j);
    for (;;) {
        const k = spacesEnd(ctx, j);
        if (char(ctx, k) !== ".") {
            break;
        }
        const s = spacesEnd(ctx, k + 1);
        const e = identifierEnd(ctx, s);
        if (e === s) {
            return undefined;
        }
        out += `.${text.slice(s, e)}`;
        j = e;
    }
    for (;;) {
        const k = spacesEnd(ctx, j);
        if (char(ctx, k) !== "[" || char(ctx, k + 1) !== "]") {
            break;
        }
        out += "[]";
        j = k + 2;
    }
    for (;;) {
        const k = spacesEnd(ctx, j);
        if (char(ctx, k) !== "[") {
            break;
        }
        const s = spacesEnd(ctx, k + 1);
        const q = char(ctx, s);
        let key: string;
        let e: number;
        if (q === '"' || q === "'") {
            const close = text.indexOf(q, s + 1);
            if (close < 0 || close >= ctx.end) {
                return undefined;
            }
            key = text.slice(s + 1, close);
            e = close + 1;
        } else {
            e = identifierEnd(ctx, s, true);
            if (e === s) {
                return undefined;
            }
            key = text.slice(s, e);
        }
        const close = spacesEnd(ctx, e);
        if (char(ctx, close) !== "]") {
            return undefined;
        }
        out += `["${key}"]`;
        j = close + 1;
    }
    return { start: i, end: j, text: out };
}

/** The end of the quoted string starting at `i` (a doubled quote escapes), or -1. */
function quotedEnd(ctx: ParserContext, i: number): number {
    const quote = ctx.text[i];
    let j = i + 1;
    while (j < ctx.end) {
        if (ctx.text[j] === quote) {
            if (char(ctx, j + 1) === quote) {
                j += 2;
                continue;
            }
            return j + 1;
        }
        j++;
    }
    return -1;
}

// Cursor helpers

/** `</cfscript` (with optional spaces after `</`) ends the script inside `<cfscript>` (02 §1.2). */
function atScriptEnd(ctx: ParserContext): boolean {
    if ((ctx.flags.inTagAttribute || ctx.flags.inCfscript) && ctx.peek() === "<" && !ctx.at("</cfscript")) {
        // Script inside a tag attribute (a closure in `<cfset>`) or `<cfscript>` can't hold a
        // tag: a `<cf` or `</cf` there means the closure or the script was left open (a
        // damaged `</cfscript>`), so its statements end there (recovery).
        const at = ctx.peek(1) === "/" ? ctx.pos + 2 : ctx.pos + 1;
        return textAt(ctx, at, "cf") && isLetter(code(ctx, at + 2));
    }
    return ctx.flags.inCfscript === true && ctx.at("</") && textAt(ctx, spacesEnd(ctx, ctx.pos + 2), "cfscript");
}

/** True when a line break comes right before the cursor, looking back over spaces (02 §2.4). */
function newlineBefore(ctx: ParserContext): boolean {
    const { tokens } = ctx;
    let i = tokens.length - 1;
    if (i < 0 || tokens[i].end !== ctx.pos) {
        return false;
    }
    for (; i >= 0; i--) {
        const kind = tokens[i].kind;
        if (kind !== "whitespace") {
            return kind === "newline";
        }
    }
    return false;
}

/** The end of the last significant token or Missing node (`ParserContext.significantEnd()`). */
function lastSignificantEnd(ctx: ParserContext): number {
    return ctx.significantEnd();
}

/**
 * The doc comment before the cursor that a declaration there takes (02 §6): the last one in the
 * trivia right before it, outside function bodies.
 */
function pendingDocComment(ctx: ParserContext): DocComment | undefined {
    if (ctx.flags.inFunction) {
        return undefined;
    }
    const { tokens } = ctx;
    for (let i = tokens.length - 1; i >= 0; i--) {
        const token = tokens[i];
        if (!isTrivia(token.kind)) {
            return undefined;
        }
        if (token.kind === "docComment") {
            const text = ctx.text.slice(token.start, token.end);
            return { kind: "DocComment", start: token.start, end: token.end, text };
        }
    }
    return undefined;
}

/**
 * Consumes the text up to `end` as tokens: identifier runs as `kind`, whitespace as trivia, quoted
 * text as a string, anything else as punctuation. For declaration names and dotted types.
 */
function takeSpan(ctx: ParserContext, end: number, kind: TokenKind): void {
    while (ctx.pos < end) {
        const c = ctx.text.charCodeAt(ctx.pos);
        let i = ctx.pos + 1;
        if (isWhitespace(c)) {
            const newline = isLineBreak(c);
            while (i < end && isWhitespace(ctx.text.charCodeAt(i)) && isLineBreak(ctx.text.charCodeAt(i)) === newline) {
                i++;
            }
            ctx.take(newline ? "newline" : "whitespace", i - ctx.pos);
        } else if (isIdentifierPart(c)) {
            while (i < end && isIdentifierPart(ctx.text.charCodeAt(i))) {
                i++;
            }
            ctx.take(kind, i - ctx.pos);
        } else if (c === 34 || c === 39) {
            const close = ctx.text.indexOf(ctx.text[ctx.pos], ctx.pos + 1);
            if (close < 0 || close >= end) {
                ctx.take("punctuation", 1);
                continue;
            }
            ctx.take("stringQuote", 1);
            if (close > ctx.pos) {
                ctx.take("stringText", close - ctx.pos);
            }
            ctx.take("stringQuote", 1);
        } else {
            ctx.take("punctuation", 1);
        }
    }
}

/** True at a recovery synchronisation point: `;`, `}`, `</cfscript>` or a line-start keyword. */
function atSync(ctx: ParserContext): boolean {
    const c = ctx.peek();
    if (c === ";" || c === "}" || atScriptEnd(ctx)) {
        return true;
    }
    if (!isLetter(code(ctx, ctx.pos))) {
        return false;
    }
    let i = ctx.pos - 1;
    while (i >= ctx.start && (ctx.text[i] === " " || ctx.text[i] === "\t")) {
        i--;
    }
    if (i >= ctx.start && !isLineBreak(ctx.text.charCodeAt(i))) {
        return false;
    }
    return SYNC_KEYWORDS.some((word) => wordAt(ctx, ctx.pos, word));
}

/**
 * Expects `ch` after trivia. Text before it is skipped as an error, but not past a line break,
 * `{`, `;`, `}` or a character of `stops`; if `ch` still isn't there, a `Missing` error is
 * reported. Returns true when `ch` was consumed.
 */
function expect(ctx: ParserContext, ch: string, stops = ""): boolean {
    ctx.skipTrivia("script");
    if (ctx.peek() === ch) {
        ctx.take("punctuation", 1);
        return true;
    }
    ctx.recover((c) => {
        const next = c.peek();
        return (
            next === ch ||
            next === "{" ||
            next === ";" ||
            next === "}" ||
            next === "\n" ||
            next === "\r" ||
            (next !== "" && stops.includes(next)) ||
            atScriptEnd(c)
        );
    });
    if (ctx.peek() === ch) {
        ctx.take("punctuation", 1);
        return true;
    }
    ctx.missing(`"${ch}"`);
    return false;
}

interface TerminatorOptions {
    /** `{}` ends the statement (param, body-less tags). */
    emptyBraces?: boolean;
    /** A line break ends the statement. */
    lineBreak?: boolean;
}

/**
 * The terminator check (02 §2.4): consumes `;` (or `{}`), or accepts a line break, the end of
 * the script or a `}`. Returns the statement's end, or undefined (nothing reported) when there is
 * no terminator.
 */
function terminator(ctx: ParserContext, options: TerminatorOptions): number | undefined {
    const end = lastSignificantEnd(ctx);
    ctx.skipTrivia("script");
    if (ctx.peek() === ";") {
        ctx.take("punctuation", 1);
        return ctx.pos;
    }
    if (options.emptyBraces && ctx.peek() === "{" && char(ctx, triviaEnd(ctx, ctx.pos + 1)) === "}") {
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
        ctx.take("punctuation", 1);
        return ctx.pos;
    }
    if (options.lineBreak && newlineBefore(ctx)) {
        return end;
    }
    if (ctx.eof || ctx.peek() === "}" || atScriptEnd(ctx)) {
        return end;
    }
    return undefined;
}

/** `terminator()`, reporting a missing one. */
function expectTerminator(ctx: ParserContext, options: TerminatorOptions): number {
    const end = terminator(ctx, options);
    if (end !== undefined) {
        return end;
    }
    const at = lastSignificantEnd(ctx);
    ctx.error("expected", "expected ; or a line break", at, at);
    return at;
}

function missingStatement(ctx: ParserContext): ExpressionStatement {
    const expression = ctx.missing("a statement");
    return { kind: "ExpressionStatement", start: expression.start, end: expression.end, expression };
}

// Entry points

/**
 * Parses statements until `until`: the end of the region, a `}` (not consumed) or `</cfscript>`
 * (not consumed). At the top level a stray `}` is an `unexpected` error and is skipped.
 */
export function parseScript(ctx: ParserContext, until: "end" | "}" | "</cfscript>"): Statement[] {
    if (until === "</cfscript>") {
        return ctx.withFlags({ inCfscript: true }, () => parseStatementList(ctx, "other", "root"));
    }
    return parseStatementList(ctx, "other", until === "}" ? "block" : "root");
}

/** Parses `{ … }` at the cursor. */
export function parseBlock(ctx: ParserContext): Block {
    return parseBlockIn(ctx, "other");
}

/** Parses the rest of a closure after `function`, which started at `start`. */
export function parseFunctionRest(ctx: ParserContext, start: number): FunctionExpression {
    const tail = parseFunctionTail(ctx, "other", true);
    const node: FunctionExpression = {
        kind: "FunctionExpression",
        start,
        end: tail.end,
        modifiers: [],
        params: tail.params,
        attributes: tail.attributes,
    };
    if (tail.body) {
        node.body = tail.body;
    }
    return node;
}

/** Parses the rest of an inline component after `component`, which started at `start`. */
export function parseComponentBody(ctx: ParserContext, start: number): ComponentDeclaration {
    return parseComponentRest(ctx, start, "component", [], undefined);
}

// Statement lists and blocks

function parseStatementList(ctx: ParserContext, where: Where, mode: ListMode): Statement[] {
    const body: Statement[] = [];
    // After one stray closer, later ones in the list are its consequences: a bracket missing
    // earlier leaves every closer after it unmatched. They are skipped without an error.
    let strayReported = false;
    const skipStray = (): void => {
        if (strayReported) {
            const start = ctx.pos;
            ctx.take("error", 1);
            body.push({ kind: "ErrorNode", start, end: ctx.pos });
            return;
        }
        strayReported = true;
        const stray = ctx.recover(() => true, { atLeastOne: true });
        if (stray) {
            body.push(stray);
        }
    };
    for (;;) {
        ctx.skipTrivia("script");
        if (ctx.eof || atScriptEnd(ctx)) {
            break;
        }
        if (ctx.peek() === "}") {
            if (mode !== "root") {
                break;
            }
            skipStray();
            continue;
        }
        if (ctx.peek() === ")" || ctx.peek() === "]") {
            skipStray();
            continue;
        }
        if (mode === "switch" && atClauseStart(ctx)) {
            break;
        }
        const before = ctx.pos;
        const statement = parseStatement(ctx, where);
        if (statement && statement.kind !== "EmptyStatement") {
            body.push(statement);
        }
        if (ctx.pos === before) {
            const skipped = ctx.recover(atSync, { atLeastOne: true });
            if (skipped) {
                body.push(skipped);
            }
        }
    }
    return body;
}

/**
 * Parses `{ … }` at the cursor in the statement context `where` (a `Where`), as the block parser
 * does everywhere. For incremental.ts, which reads a block again from its `RegionState`.
 * @internal
 */
export function reparseBlock(ctx: ParserContext, where: string): Block {
    return parseBlockIn(ctx, where as Where);
}

function parseBlockIn(ctx: ParserContext, where: Where): Block {
    const start = ctx.pos;
    if (ctx.peek() !== "{") {
        ctx.missing('"{"');
        return { kind: "Block", start, end: start, body: [] };
    }
    const entry = ctx.regionEntry();
    ctx.take("punctuation", 1);
    const body = parseStatementList(ctx, where, "block");
    const closed = ctx.peek() === "}";
    if (closed) {
        ctx.take("punctuation", 1);
    } else {
        ctx.error("unclosed", "unclosed {", start, start + 1);
    }
    const block: Block = { kind: "Block", start, end: ctx.pos, body };
    if (closed) {
        // Only a block closed by its own `}` can be read again alone.
        ctx.regionExit(block, entry, where);
    }
    return block;
}

/** One statement where the grammar requires one (the body of if, while, for …). */
function parseBody(ctx: ParserContext, where: Where): Statement {
    ctx.skipTrivia("script");
    if (ctx.eof || ctx.peek() === "}" || atScriptEnd(ctx)) {
        return missingStatement(ctx);
    }
    const before = ctx.pos;
    const statement = parseStatement(ctx, where);
    if (statement && ctx.pos > before) {
        return statement;
    }
    return ctx.recover(atSync, { atLeastOne: true }) ?? missingStatement(ctx);
}

/** A block, or one statement wrapped in a block of its range (try, catch and finally bodies). */
function parseBlockBody(ctx: ParserContext, where: Where): Block {
    ctx.skipTrivia("script");
    if (ctx.peek() === "{") {
        return parseBlockIn(ctx, where);
    }
    const statement = parseBody(ctx, where);
    const body = statement.kind === "EmptyStatement" ? [] : [statement];
    return { kind: "Block", start: statement.start, end: statement.end, body };
}

/** Skips the rest of a construct that nests too deep: up to the `}` that closes the enclosing block. */
function skipTooDeep(ctx: ParserContext): ErrorNode | undefined {
    let depth = 0;
    return ctx.recover((c) => {
        const next = c.peek();
        if (next === "{") {
            depth++;
        } else if (next === "}") {
            if (depth === 0) {
                return true;
            }
            depth--;
        }
        return atScriptEnd(c);
    });
}

// Statements

/** One statement at the cursor (after trivia), or undefined when no rule matched and nothing was read. */
function parseStatement(ctx: ParserContext, where: Where): Statement | undefined {
    return ctx.nest(
        () => statementAt(ctx, where),
        () => skipTooDeep(ctx),
    );
}

/** The rules of 02 §3.2, in order. */
function statementAt(ctx: ParserContext, where: Where): Statement | undefined {
    const doc = pendingDocComment(ctx);
    const pos = ctx.pos;
    if (ctx.peek() === ";") {
        ctx.take("punctuation", 1);
        const empty: EmptyStatement = { kind: "EmptyStatement", start: pos, end: ctx.pos };
        return empty;
    }
    if (keywordParenAt(ctx, pos, "if")) {
        return parseIf(ctx);
    }
    if (where === "component" && keywordSpaceAt(ctx, pos, "property")) {
        const property = parseProperty(ctx, doc);
        if (property) {
            return property;
        }
    }
    if (keywordSpaceAt(ctx, pos, "param")) {
        // A param that fails is read again as an expression (02 §4.16).
        return parseParam(ctx) ?? parseExpressionStatement(ctx, where);
    }
    const fn = tryFunctionDeclaration(ctx, where, doc);
    if (fn) {
        return fn;
    }
    const loop = tryLoop(ctx);
    if (loop) {
        return loop;
    }
    if (textAt(ctx, pos, "return") && !isIdentifierPart(code(ctx, pos + 6))) {
        return parseReturn(ctx);
    }
    if (keywordParenAt(ctx, pos, "switch")) {
        return parseSwitch(ctx);
    }
    if (keywordBodyAt(ctx, pos, "try")) {
        return parseTry(ctx);
    }
    if (ctx.at("```")) {
        return parseTagIsland(ctx);
    }
    if (textAt(ctx, pos, "static") && char(ctx, spacesEnd(ctx, pos + 6)) === "{") {
        return parseStaticBlock(ctx);
    }
    const component = tryComponent(ctx, doc) ?? tryMisspelledComponent(ctx, where, doc);
    if (component) {
        return component;
    }
    const tag = tryScriptTag(ctx, doc);
    if (tag) {
        return tag;
    }
    const call = tryCallTag(ctx, doc);
    if (call) {
        return call;
    }
    if (ctx.peek() === "{") {
        return parseBlockIn(ctx, where);
    }
    return parseExpressionStatement(ctx, where);
}

/** `( expression )` after a keyword; the rule checked that `(` follows. */
function parseCondition(ctx: ParserContext): Expression {
    ctx.skipTrivia("script");
    ctx.take("punctuation", 1);
    const test = parseExpression(ctx);
    expect(ctx, ")");
    return test;
}

// if / else if / else (02 §4.4)

function parseIf(ctx: ParserContext): If {
    const first = parseIfHead(ctx);
    const chain = [first];
    let current = first;
    // else-if chains are a loop, not a recursion: they can be long.
    for (;;) {
        const before = ctx.mark();
        ctx.skipTrivia("script");
        if (!textAt(ctx, ctx.pos, "else")) {
            ctx.reset(before);
            break;
        }
        const afterElse = ctx.pos + 4;
        const next = code(ctx, afterElse);
        const elseIf = keywordParenAt(ctx, triviaEnd(ctx, afterElse), "if");
        // A plain `else` needs `{`, whitespace or `/` after it. `else;` is read as `else` with an
        // empty statement (docs/parser/deviations.md).
        if (!elseIf && !(next === 123 || isWhitespace(next) || next === 47 || next === 59)) {
            ctx.reset(before);
            break;
        }
        ctx.take("keyword", 4);
        if (elseIf) {
            ctx.skipTrivia("script");
            const inner = parseIfHead(ctx);
            current.alternate = inner;
            chain.push(inner);
            current = inner;
            continue;
        }
        current.alternate = parseBody(ctx, "other");
        break;
    }
    const end = (current.alternate ?? current.consequent).end;
    for (const node of chain) {
        node.end = end;
    }
    return first;
}

/** `if (test) consequent`, without the else. */
function parseIfHead(ctx: ParserContext): If {
    const start = ctx.pos;
    ctx.take("keyword", 2);
    const test = parseCondition(ctx);
    const consequent = parseBody(ctx, "other");
    return { kind: "If", start, end: consequent.end, test, consequent };
}

// Loops (02 §4.6, §4.7)

function tryLoop(ctx: ParserContext): While | DoWhile | For | ForIn | undefined {
    const start = ctx.pos;
    let keywordAt = start;
    let label: DeclName | undefined;
    const name = scanDeclName(ctx, start);
    if (name) {
        const colon = spacesEnd(ctx, name.end);
        if (char(ctx, colon) === ":" && char(ctx, colon + 1) !== ":") {
            const after = triviaEnd(ctx, colon + 1);
            if (isLoopKeyword(ctx, after)) {
                label = name;
                keywordAt = after;
            }
        }
    }
    if (!isLoopKeyword(ctx, keywordAt)) {
        return undefined;
    }
    if (label) {
        takeSpan(ctx, label.end, "identifier");
        ctx.skipTrivia("script");
        ctx.take("punctuation", 1);
        ctx.skipTrivia("script");
    }
    const text = label?.text;
    if (textAt(ctx, ctx.pos, "while")) {
        ctx.take("keyword", 5);
        const test = parseCondition(ctx);
        const body = parseBody(ctx, "other");
        return withLabel<While>({ kind: "While", start, end: body.end, test, body }, text);
    }
    if (textAt(ctx, ctx.pos, "do")) {
        ctx.take("keyword", 2);
        const body = parseBody(ctx, "other");
        let end = body.end;
        let test: Expression;
        const before = ctx.mark();
        ctx.skipTrivia("script");
        // No terminator after `)`: a `;` there is an empty statement.
        if (keywordParenAt(ctx, ctx.pos, "while")) {
            ctx.take("keyword", 5);
            test = parseCondition(ctx);
            end = lastSignificantEnd(ctx);
        } else {
            ctx.reset(before);
            test = ctx.missing('"while"');
        }
        return withLabel<DoWhile>({ kind: "DoWhile", start, end, body, test }, text);
    }
    return parseFor(ctx, start, text);
}

function isLoopKeyword(ctx: ParserContext, i: number): boolean {
    return keywordParenAt(ctx, i, "while") || keywordParenAt(ctx, i, "for") || keywordBodyAt(ctx, i, "do");
}

function withLabel<T extends { label?: string }>(node: T, label: string | undefined): T {
    if (label !== undefined) {
        node.label = label;
    }
    return node;
}

/** `var` followed by whitespace and an identifier (02 §4.3). */
function atVar(ctx: ParserContext): boolean {
    return keywordSpaceAt(ctx, ctx.pos, "var") && isIdentifierStart(code(ctx, triviaEnd(ctx, ctx.pos + 3)));
}

/** `var target = value`, from the expression after `var`. */
function varStatement(start: number, expression: Expression): VarStatement {
    if (expression.kind === "Assignment" && expression.operator === "ASSIGN") {
        return { kind: "VarStatement", start, end: expression.end, target: expression.target, value: expression.value };
    }
    return { kind: "VarStatement", start, end: expression.end, target: expression };
}

function parseFor(ctx: ParserContext, start: number, label: string | undefined): For | ForIn {
    ctx.take("keyword", 3);
    ctx.skipTrivia("script");
    ctx.take("punctuation", 1);
    ctx.skipTrivia("script");
    let init: Expression | VarStatement | undefined;
    if (ctx.peek() !== ";") {
        const varStart = ctx.pos;
        const declaresVar = atVar(ctx);
        if (declaresVar) {
            ctx.take("keyword", 3);
        }
        const left = parseExpression(ctx);
        ctx.skipTrivia("script");
        // `in` needs no word boundary (02 §2.3).
        if (textAt(ctx, ctx.pos, "in")) {
            ctx.take("keyword", 2);
            const iterable = parseExpression(ctx);
            expect(ctx, ")");
            const body = parseBody(ctx, "other");
            const node: ForIn = { kind: "ForIn", start, end: body.end, declaresVar, variable: left, iterable, body };
            return withLabel(node, label);
        }
        init = declaresVar ? varStatement(varStart, left) : left;
    }
    // One expression per slot: `for (i = 0, j = 0; …)` is an error in Lucee too.
    expect(ctx, ";", ")");
    ctx.skipTrivia("script");
    let test: Expression | undefined;
    if (ctx.peek() !== ";") {
        test = parseExpression(ctx);
    }
    expect(ctx, ";", ")");
    ctx.skipTrivia("script");
    let update: Expression | undefined;
    if (ctx.peek() !== ")") {
        update = parseExpression(ctx);
    }
    expect(ctx, ")");
    const body = parseBody(ctx, "other");
    const node: For = { kind: "For", start, end: body.end, body };
    if (init) {
        node.init = init;
    }
    if (test) {
        node.test = test;
    }
    if (update) {
        node.update = update;
    }
    return withLabel(node, label);
}

// return (02 §4.11)

function parseReturn(ctx: ParserContext): Return {
    const start = ctx.pos;
    ctx.take("keyword", 6);
    const keywordEnd = ctx.pos;
    ctx.skipTrivia("script");
    if (ctx.peek() === ";") {
        ctx.take("punctuation", 1);
        return { kind: "Return", start, end: ctx.pos };
    }
    // A line break doesn't end a bare return: `return⏎ x;` returns x.
    if (ctx.eof || ctx.peek() === "}" || atScriptEnd(ctx)) {
        return { kind: "Return", start, end: keywordEnd };
    }
    const argument = parseExpression(ctx);
    const end = expectTerminator(ctx, { lineBreak: true });
    return { kind: "Return", start, end: Math.max(end, argument.end), argument };
}

// switch (02 §4.5)

/** `case` not followed by a letter or `_`: the looser clause boundary, used in both places. */
function atCase(ctx: ParserContext): boolean {
    const c = code(ctx, ctx.pos + 4);
    return ctx.at("case") && !isLetter(c) && c !== 95;
}

function atDefault(ctx: ParserContext): boolean {
    return ctx.at("default") && char(ctx, spacesEnd(ctx, ctx.pos + 7)) === ":";
}

function atClauseStart(ctx: ParserContext): boolean {
    return atCase(ctx) || atDefault(ctx);
}

function parseSwitch(ctx: ParserContext): Switch {
    const start = ctx.pos;
    ctx.take("keyword", 6);
    const discriminant = parseCondition(ctx);
    const cases: SwitchCase[] = [];
    ctx.skipTrivia("script");
    const open = ctx.pos;
    if (ctx.peek() === "{") {
        ctx.take("punctuation", 1);
    } else {
        ctx.missing('"{"');
        // With `case` or `default` next, only the `{` is missing: read the cases (recovery).
        if (!atCase(ctx) && !atDefault(ctx)) {
            return { kind: "Switch", start, end: lastSignificantEnd(ctx), discriminant, cases };
        }
    }
    let sawDefault = false;
    for (;;) {
        ctx.skipTrivia("script");
        if (ctx.eof || atScriptEnd(ctx)) {
            ctx.error("unclosed", "unclosed {", open, open + 1);
            break;
        }
        if (ctx.peek() === "}") {
            ctx.take("punctuation", 1);
            break;
        }
        const clauseStart = ctx.pos;
        let test: Expression | undefined;
        if (atCase(ctx)) {
            ctx.take("keyword", 4);
            test = parseExpression(ctx, { colon: true });
        } else if (atDefault(ctx)) {
            if (sawDefault) {
                ctx.error("unexpected", "a second default", clauseStart, clauseStart + 7);
            }
            sawDefault = true;
            ctx.take("keyword", 7);
        } else {
            ctx.error("expected", "expected case or default", clauseStart, clauseStart);
            ctx.recover((c) => c.peek() === "}" || atClauseStart(c) || atScriptEnd(c), { atLeastOne: true });
            continue;
        }
        expect(ctx, ":");
        const body = parseStatementList(ctx, "other", "switch");
        const end = body.length > 0 ? body[body.length - 1].end : lastSignificantEnd(ctx);
        const clause: SwitchCase = { kind: "SwitchCase", start: clauseStart, end, body };
        if (test) {
            clause.test = test;
        }
        cases.push(clause);
    }
    return { kind: "Switch", start, end: lastSignificantEnd(ctx), discriminant, cases };
}

// try / catch / finally (02 §4.8)

function parseTry(ctx: ParserContext): Try {
    const start = ctx.pos;
    ctx.take("keyword", 3);
    const block = parseBlockBody(ctx, "other");
    const handlers: Catch[] = [];
    let end = block.end;
    for (;;) {
        const before = ctx.mark();
        ctx.skipTrivia("script");
        if (!keywordParenAt(ctx, ctx.pos, "catch")) {
            ctx.reset(before);
            break;
        }
        const handler = parseCatch(ctx);
        handlers.push(handler);
        end = handler.end;
    }
    const node: Try = { kind: "Try", start, end, block, handlers };
    const before = ctx.mark();
    ctx.skipTrivia("script");
    if (keywordBodyAt(ctx, ctx.pos, "finally")) {
        ctx.take("keyword", 7);
        node.finalizer = parseBlockBody(ctx, "other");
        node.end = node.finalizer.end;
    } else {
        ctx.reset(before);
        if (handlers.length === 0) {
            ctx.error("expected", "expected catch or finally", end, end);
        }
    }
    return node;
}

function parseCatch(ctx: ParserContext): Catch {
    const start = ctx.pos;
    ctx.take("keyword", 5);
    ctx.skipTrivia("script");
    ctx.take("punctuation", 1);
    ctx.skipTrivia("script");
    let type: string | undefined;
    let typeStart: number | undefined;
    let variable: CatchVariable;
    const c = ctx.peek();
    const close = c === '"' || c === "'" ? quotedEnd(ctx, ctx.pos) : -1;
    const first = identifierEnd(ctx, ctx.pos);
    if (close > 0) {
        typeStart = ctx.pos + 1;
        type = ctx.text.slice(typeStart, close - 1);
        takeSpan(ctx, close, "identifier");
        variable = catchVariable(ctx);
    } else if (first > ctx.pos) {
        let end = first;
        let text = ctx.text.slice(ctx.pos, first);
        for (;;) {
            const dot = spacesEnd(ctx, end);
            if (char(ctx, dot) !== ".") {
                break;
            }
            const s = spacesEnd(ctx, dot + 1);
            const e = identifierEnd(ctx, s);
            if (e === s) {
                break;
            }
            text += `.${ctx.text.slice(s, e)}`;
            end = e;
        }
        if (char(ctx, triviaEnd(ctx, end)) === ")") {
            // A name alone, dotted or not, is the variable, and the type is any (02 §4.8).
            variable = catchVariable(ctx);
        } else {
            typeStart = ctx.pos;
            type = text;
            takeSpan(ctx, end, "identifier");
            variable = catchVariable(ctx);
        }
    } else {
        variable = { expression: ctx.missing("a catch type"), declaresVar: false };
    }
    expect(ctx, ")");
    const body = parseBlockBody(ctx, "other");
    const node: Catch = { kind: "Catch", start, end: body.end, variable: variable.expression, body };
    if (type !== undefined) {
        node.type = type;
        node.typeStart = typeStart;
    }
    if (variable.declaresVar) {
        node.declaresVar = true;
    }
    return node;
}

interface CatchVariable {
    expression: Expression;
    declaresVar: boolean;
}

/** The catch variable: an expression, usually a name, after an optional `var` (02 §4.8). */
function catchVariable(ctx: ParserContext): CatchVariable {
    ctx.skipTrivia("script");
    const declaresVar = atVar(ctx);
    if (declaresVar) {
        ctx.take("keyword", 3);
        ctx.skipTrivia("script");
    }
    if (ctx.identifierLength() === 0) {
        return { expression: ctx.missing("a variable name"), declaresVar };
    }
    return { expression: parseExpression(ctx), declaresVar };
}

// Tag islands (02 §4.20) and static blocks (02 §4.14)

/**
 * Where the tag island whose content starts at `from` ends: the first three backticks, or -1.
 * Six backticks are a literal three (01 §4.17). Inside a `<cf…>` or `</cf…>` tag, a quoted
 * string that closes on its line hides backticks, as Lucee reads them as string text; a string
 * that doesn't close there doesn't, so a half-typed `` ```<cfset x = "``` `` still ends at its
 * backticks (docs/parser/deviations.md).
 */
function islandEnd(ctx: ParserContext, from: number): number {
    const { text, end } = ctx;
    let inTag = false;
    let i = from;
    while (i < end) {
        const c = text.charCodeAt(i);
        if (c === 96 && text.startsWith("```", i) && i + 3 <= end) {
            if (text.startsWith("``````", i) && i + 6 <= end) {
                i += 6;
                continue;
            }
            return i;
        }
        if (!inTag) {
            if (c === 60 && (textAt(ctx, i + 1, "cf") || (code(ctx, i + 1) === 47 && textAt(ctx, i + 2, "cf")))) {
                inTag = true;
            }
        } else if (c === 62) {
            inTag = false;
        } else if (c === 34 || c === 39) {
            let j = i + 1;
            while (j < end && text.charCodeAt(j) !== c && !isLineBreak(text.charCodeAt(j))) {
                j++;
            }
            if (j < end && text.charCodeAt(j) === c) {
                i = j + 1;
                continue;
            }
        }
        i++;
    }
    return -1;
}

function parseTagIsland(ctx: ParserContext): TagIsland {
    const start = ctx.pos;
    ctx.take("punctuation", 3);
    const close = islandEnd(ctx, ctx.pos);
    // The island's template can't read past its closing backticks: the region ends there. The
    // same context keeps one prescan budget and `degraded` for the whole parse.
    const body = ctx.withEnd(close < 0 ? ctx.end : close, () => {
        const nodes = ctx.withFlags({ hashes: false, inCfscript: false }, () => parseTemplate(ctx, () => false));
        const rest = ctx.recover(() => false);
        if (rest) {
            nodes.push(rest);
        }
        return nodes;
    });
    if (close < 0) {
        ctx.error("unclosed", "unclosed tag island", start, start + 3);
    } else {
        ctx.take("punctuation", 3);
    }
    return { kind: "TagIsland", start, end: ctx.pos, body };
}

function parseStaticBlock(ctx: ParserContext): StaticBlock {
    const start = ctx.pos;
    ctx.take("keyword", 6);
    ctx.skipTrivia("script");
    const body = parseBlockIn(ctx, "static");
    return { kind: "StaticBlock", start, end: body.end, body };
}

// Functions (02 §4.9, §4.10)

interface Word {
    start: number;
    end: number;
    text: string;
    lower: string;
}

/** The declaration prefix (02 §4.9): up to six words, one of them `function`. */
function tryFunctionDeclaration(
    ctx: ParserContext,
    where: Where,
    doc: DocComment | undefined,
): FunctionDeclaration | undefined {
    const words: Word[] = [];
    let i = ctx.pos;
    while (words.length < 6) {
        if (words.length > 0) {
            i = triviaEnd(ctx, i);
        }
        const name = scanDeclName(ctx, i);
        if (!name) {
            break;
        }
        words.push({ start: i, end: name.end, text: name.text, lower: name.text.toLowerCase() });
        i = name.end;
    }
    let fn = -1;
    for (let k = words.length - 1; k >= 0; k--) {
        if (words[k].lower === "function") {
            fn = k;
            break;
        }
    }
    if (fn < 0) {
        return undefined;
    }
    let nameWord: Word | undefined;
    if (fn === words.length - 1) {
        // `public function (…)`: Lucee fails. Read it as a function that misses its name, but only
        // after modifier words, so `return function (…)` is still a return of a closure.
        const modifiersOnly = words
            .slice(0, fn)
            .every((w) => ACCESS.includes(w.lower) || FUNCTION_MODIFIERS.includes(w.lower));
        if (fn === 0 || !modifiersOnly || char(ctx, triviaEnd(ctx, words[fn].end)) !== "(") {
            return undefined;
        }
    } else {
        nameWord = words[fn + 1];
        if (nameWord.text.includes("[")) {
            return undefined;
        }
    }
    const start = doc?.start ?? ctx.pos;
    let access: string | undefined;
    const modifiers: string[] = [];
    let returnType: TypeName | undefined;
    for (let k = 0; k < fn; k++) {
        const word = words[k];
        ctx.skipTrivia("script");
        if (ACCESS.includes(word.lower) && access === undefined) {
            access = word.lower;
            ctx.take("keyword", word.end - word.start);
        } else if (FUNCTION_MODIFIERS.includes(word.lower) && modifierFits(modifiers, word.lower)) {
            modifiers.push(word.lower);
            ctx.take("keyword", word.end - word.start);
        } else if (returnType === undefined) {
            takeSpan(ctx, word.end, "identifier");
            returnType = { kind: "TypeName", start: word.start, end: word.end, text: word.text };
        } else {
            ctx.error("unexpected", `unexpected "${word.text}"`, word.start, word.end);
            takeSpan(ctx, word.end, "identifier");
        }
    }
    ctx.skipTrivia("script");
    ctx.take("keyword", 8);
    let name: Identifier | Missing;
    if (nameWord) {
        ctx.skipTrivia("script");
        takeSpan(ctx, nameWord.end, "identifier");
        name = { kind: "Identifier", start: nameWord.start, end: nameWord.end, name: nameWord.text };
    } else {
        name = ctx.missing("a function name");
    }
    const tail = parseFunctionTail(ctx, where, false);
    const node: FunctionDeclaration = {
        kind: "FunctionDeclaration",
        start,
        end: tail.end,
        ...(access !== undefined ? { access } : {}),
        modifiers,
        name,
        params: tail.params,
        attributes: tail.attributes,
    };
    if (returnType) {
        node.returnType = returnType;
    }
    if (tail.body) {
        node.body = tail.body;
    }
    if (doc) {
        node.docComment = doc;
    }
    return node;
}

/** Only `static` and `final` combine (LDEV-3683); any other repeat or pair is a return type. */
function modifierFits(modifiers: readonly string[], word: string): boolean {
    if (modifiers.length === 0) {
        return true;
    }
    if (modifiers.length === 1 && modifiers[0] !== word) {
        return (modifiers[0] === "static" && word === "final") || (modifiers[0] === "final" && word === "static");
    }
    return false;
}

interface FunctionTail {
    params: Parameter[];
    attributes: Attribute[];
    body?: Block;
    end: number;
}

/** `( arguments ) attributes body` of a function or closure. */
function parseFunctionTail(ctx: ParserContext, where: Where, closure: boolean): FunctionTail {
    const params: Parameter[] = [];
    const attributes: Attribute[] = [];
    ctx.skipTrivia("script");
    if (ctx.peek() !== "(") {
        ctx.missing('"("');
        const before = ctx.mark();
        ctx.skipTrivia("script");
        if (ctx.peek() === "{") {
            const body = parseFunctionBody(ctx, attributes);
            return { params, attributes, body, end: body.end };
        }
        ctx.reset(before);
        return { params, attributes, end: lastSignificantEnd(ctx) };
    }
    ctx.take("punctuation", 1);
    for (;;) {
        ctx.skipTrivia("script");
        if (!isIdentifierStart(code(ctx, ctx.pos))) {
            break;
        }
        params.push(parseParameter(ctx));
        ctx.skipTrivia("script");
        if (ctx.peek() !== ",") {
            break;
        }
        ctx.take("punctuation", 1);
    }
    expect(ctx, ")");
    const afterParen = ctx.mark();
    ctx.skipTrivia("script");
    // LDEV-1818: in an interface, a line break after `)` ends a signature.
    if (
        where === "interface" &&
        !closure &&
        newlineBefore(ctx) &&
        ctx.peek() !== "{" &&
        ctx.peek() !== ";" &&
        !atNamedValue(ctx)
    ) {
        ctx.reset(afterParen);
        return { params, attributes, end: lastSignificantEnd(ctx) };
    }
    for (;;) {
        ctx.skipTrivia("script");
        if (tagIdentifierEnd(ctx, ctx.pos, false) === ctx.pos) {
            break;
        }
        attributes.push(parseFunctionAttribute(ctx));
    }
    if (ctx.peek() === "{") {
        const body = parseFunctionBody(ctx, attributes);
        return { params, attributes, body, end: body.end };
    }
    if (ctx.peek() === ";") {
        // An empty body: abstract functions and interface members.
        ctx.take("punctuation", 1);
        return { params, attributes, end: ctx.pos };
    }
    if (!(where === "interface" && (ctx.eof || ctx.peek() === "}"))) {
        ctx.missing('"{"');
    }
    return { params, attributes, end: lastSignificantEnd(ctx) };
}

/** `name =` or `name :` at the cursor. */
function atNamedValue(ctx: ParserContext): boolean {
    const end = tagIdentifierEnd(ctx, ctx.pos, false);
    if (end === ctx.pos) {
        return false;
    }
    const c = char(ctx, triviaEnd(ctx, end));
    return c === "=" || c === ":";
}

/** A function body `{ … }`; a `type="java"` body is kept as raw text (02 §4.21). */
function parseFunctionBody(ctx: ParserContext, attributes: readonly Attribute[]): Block {
    const java = attributes.some((a) => a.name.toLowerCase() === "type" && isJavaType(a.value));
    if (!java) {
        return ctx.withFlags({ inFunction: true }, () => parseBlockIn(ctx, "function"));
    }
    // A brace-depth scan that skips quoted text; a quote after a backslash is escaped.
    const start = ctx.pos;
    let depth = 0;
    let i = start;
    let close = -1;
    while (i < ctx.end) {
        const c = ctx.text[i];
        if ((c === '"' || c === "'") && ctx.text[i - 1] !== "\\") {
            let j = i + 1;
            while (j < ctx.end && !(ctx.text[j] === c && ctx.text[j - 1] !== "\\")) {
                j++;
            }
            i = j + 1;
            continue;
        }
        if (c === "{") {
            depth++;
        } else if (c === "}" && --depth === 0) {
            close = i;
            break;
        }
        i++;
    }
    ctx.take("punctuation", 1);
    const rawEnd = close < 0 ? ctx.end : close;
    if (rawEnd > ctx.pos) {
        ctx.take("text", rawEnd - ctx.pos);
    }
    if (close < 0) {
        ctx.error("unclosed", "unclosed {", start, start + 1);
    } else {
        ctx.take("punctuation", 1);
    }
    return { kind: "Block", start, end: ctx.pos, body: [] };
}

function isJavaType(value: Attribute["value"]): boolean {
    if (value?.kind === "StringLiteral") {
        const part = value.parts[0];
        return value.parts.length === 1 && part.kind === "StringText" && part.value.toLowerCase() === "java";
    }
    return value?.kind === "UnquotedValue" && value.text.toLowerCase() === "java";
}

/** One argument of a function declaration (02 §4.10). */
function parseParameter(ctx: ParserContext): Parameter {
    const start = ctx.pos;
    let required = false;
    let final = false;
    for (let n = 0; n < 2; n++) {
        const end = identifierEnd(ctx, ctx.pos);
        const word = ctx.text.slice(ctx.pos, end).toLowerCase();
        const fits = (word === "required" && !required) || (word === "final" && !final);
        // A modifier only counts when another word follows it: `f(required)` names an argument.
        if (!fits || !isIdentifierStart(code(ctx, triviaEnd(ctx, end)))) {
            break;
        }
        ctx.take("keyword", end - ctx.pos);
        ctx.skipTrivia("script");
        if (word === "required") {
            required = true;
        } else {
            final = true;
        }
    }
    const first = scanDeclName(ctx, ctx.pos);
    let type: TypeName | undefined;
    let name: Identifier | Missing;
    if (!first) {
        name = ctx.missing("an argument name");
    } else {
        takeSpan(ctx, first.end, "identifier");
        const next = triviaEnd(ctx, first.end);
        const c = char(ctx, next);
        if (c !== ")" && c !== "=" && c !== ":" && c !== "," && isIdentifierStart(code(ctx, next))) {
            type = { kind: "TypeName", start: first.start, end: first.end, text: first.text };
            ctx.skipTrivia("script");
            const nameStart = ctx.pos;
            ctx.take("identifier", ctx.identifierLength());
            name = { kind: "Identifier", start: nameStart, end: ctx.pos, name: ctx.text.slice(nameStart, ctx.pos) };
        } else {
            name = { kind: "Identifier", start: first.start, end: first.end, name: first.text };
        }
    }
    const node: Parameter = { kind: "Parameter", start, end: name.end, name, required, attributes: [] };
    if (final) {
        node.final = true;
    }
    if (type) {
        node.type = type;
    }
    const before = ctx.mark();
    ctx.skipTrivia("script");
    if ((ctx.peek() === "=" && ctx.peek(1) !== "=") || (ctx.peek() === ":" && ctx.peek(1) !== ":")) {
        ctx.take("operator", 1);
        node.default = parseExpression(ctx);
        node.end = Math.max(node.end, node.default.end);
    } else {
        ctx.reset(before);
    }
    // Attributes end at `,` or `)`: `f(a=1 b=2)` gives `a` the attribute `b` (02 §4.10).
    for (;;) {
        const mark = ctx.mark();
        ctx.skipTrivia("script");
        if (tagIdentifierEnd(ctx, ctx.pos, false) === ctx.pos) {
            ctx.reset(mark);
            break;
        }
        const attribute = parseFunctionAttribute(ctx);
        node.attributes.push(attribute);
        node.end = attribute.end;
    }
    return node;
}

/**
 * `name`, `name=value` or `name:value` after a function's `)` or an argument (02 §4.9). For an
 * unknown name, `a:b` with no value after `b` is the compound name `a:b`.
 */
function parseFunctionAttribute(ctx: ParserContext): Attribute {
    const nameStart = ctx.pos;
    ctx.take("attributeName", tagIdentifierEnd(ctx, ctx.pos, false) - ctx.pos);
    const name = ctx.text.slice(nameStart, ctx.pos);
    const attribute: Attribute = {
        kind: "Attribute",
        start: nameStart,
        end: ctx.pos,
        name,
        nameStart,
        nameEnd: ctx.pos,
        implicit: false,
    };
    const before = ctx.mark();
    ctx.skipTrivia("script");
    const c = ctx.peek();
    if (c === "=" && ctx.peek(1) !== "=") {
        ctx.take("operator", 1);
        setValue(attribute, parseExpression(ctx));
        return attribute;
    }
    if (c === ":" && ctx.peek(1) !== ":") {
        if (!KNOWN_FUNCTION_ATTRIBUTES.has(name.toLowerCase())) {
            const s = triviaEnd(ctx, ctx.pos + 1);
            const e = tagIdentifierEnd(ctx, s, false);
            const after = char(ctx, triviaEnd(ctx, e));
            if (e > s && after !== "=" && after !== ":") {
                ctx.take("attributeName", 1);
                ctx.skipTrivia("script");
                ctx.take("attributeName", e - ctx.pos);
                attribute.name = `${name}:${ctx.text.slice(s, e)}`;
                attribute.nameEnd = ctx.pos;
                attribute.end = ctx.pos;
                return attribute;
            }
        }
        ctx.take("operator", 1);
        setValue(attribute, parseExpression(ctx));
        return attribute;
    }
    ctx.reset(before);
    return attribute;
}

function setValue(attribute: Attribute, value: Expression | UnquotedValue): void {
    attribute.value = value;
    attribute.end = Math.max(attribute.end, value.end);
}

// Components (02 §4.13)

function tryComponent(ctx: ParserContext, doc: DocComment | undefined): ComponentDeclaration | undefined {
    const start = doc?.start ?? ctx.pos;
    let i = ctx.pos;
    const modifiers: string[] = [];
    for (const modifier of ["abstract", "final"]) {
        if (wordAt(ctx, i, modifier)) {
            const next = triviaEnd(ctx, i + modifier.length);
            if (next > i + modifier.length && textAt(ctx, next, "component")) {
                modifiers.push(modifier);
                i = next;
            }
            break;
        }
    }
    let keyword: "component" | "interface";
    if (textAt(ctx, i, "component")) {
        keyword = "component";
    } else if (modifiers.length === 0 && textAt(ctx, i, "interface")) {
        keyword = "interface";
    } else {
        return undefined;
    }
    // Followed by whitespace, `;`, `{` or the end, and not by `_ =` or `_ (` (02 §5.3).
    const after = i + keyword.length;
    const c = code(ctx, after);
    if (!(isWhitespace(c) || c === 59 || c === 123 || after >= ctx.end)) {
        return undefined;
    }
    const next = char(ctx, spacesEnd(ctx, after));
    if (isWhitespace(c) && (next === "=" || next === "(")) {
        return undefined;
    }
    if (modifiers.length > 0) {
        ctx.take("keyword", modifiers[0].length);
        ctx.skipTrivia("script");
    }
    ctx.take("keyword", keyword.length);
    return parseComponentRest(ctx, start, keyword, modifiers, doc);
}

/**
 * True when `line` is `name=value` pairs, then `{` and nothing else: names of word characters,
 * `.`, `:` and `-`; values quoted or words. A single left-to-right scan.
 */
function attributesThenBrace(line: string): boolean {
    const isName = (c: string): boolean => /[\w.:-]/.test(c);
    const isSpace = (c: string | undefined): boolean => c === " " || c === "\t";
    let i = 0;
    for (;;) {
        while (isSpace(line[i])) {
            i++;
        }
        if (line[i] === "{") {
            return i === line.length - 1;
        }
        const nameStart = i;
        while (i < line.length && isName(line[i])) {
            i++;
        }
        if (i === nameStart) {
            return false;
        }
        while (isSpace(line[i])) {
            i++;
        }
        if (line[i] !== "=") {
            return false;
        }
        i++;
        while (isSpace(line[i])) {
            i++;
        }
        const c = line[i];
        if (c === '"' || c === "'") {
            const close = line.indexOf(c, i + 1);
            if (close < 0) {
                return false;
            }
            i = close + 1;
        } else {
            const valueStart = i;
            while (i < line.length && /[\w.]/.test(line[i])) {
                i++;
            }
            if (i === valueStart) {
                return false;
            }
        }
    }
}

/**
 * Recovery in a script component file, at the top level: a line `word attributes… {` where the
 * component keyword should be (a misspelled `component`) is read as a component, with one error,
 * so its members stay members. Top-level statements aren't valid in such a file anyway.
 */
function tryMisspelledComponent(
    ctx: ParserContext,
    where: Where,
    doc: DocComment | undefined,
): ComponentDeclaration | undefined {
    if (!ctx.flags.componentFile || where !== "other" || ctx.flags.inComponent || ctx.flags.inFunction) {
        return undefined;
    }
    const length = ctx.identifierLength();
    const after = ctx.pos + length;
    if (length === 0 || !(code(ctx, after) === 32 || code(ctx, after) === 9 || code(ctx, after) === 123)) {
        return undefined;
    }
    let lineEnd = after;
    while (lineEnd < ctx.end && !isLineBreak(code(ctx, lineEnd))) {
        lineEnd++;
    }
    if (!attributesThenBrace(ctx.text.slice(after, lineEnd).trim())) {
        return undefined;
    }
    const start = doc?.start ?? ctx.pos;
    ctx.error("expected", "expected component or interface", ctx.pos, after);
    ctx.take("error", length);
    return parseComponentRest(ctx, start, "component", [], doc);
}

/** The attributes and body of a component or interface, after its keyword. */
function parseComponentRest(
    ctx: ParserContext,
    start: number,
    keyword: "component" | "interface",
    modifiers: string[],
    doc: DocComment | undefined,
): ComponentDeclaration {
    const attributes = parseTagAttributes(ctx, { simple: true });
    ctx.skipTrivia("script");
    const where: Where = keyword === "interface" ? "interface" : "component";
    const body = ctx.withFlags({ inComponent: true, inFunction: false }, () => parseBlockIn(ctx, where));
    // The rest of the parse is inside a component (02 §4.13).
    ctx.flags.inComponent = true;
    const node: ComponentDeclaration = {
        kind: "ComponentDeclaration",
        start,
        end: body.end,
        keyword,
        modifiers,
        attributes,
        body,
    };
    if (doc) {
        node.docComment = doc;
    }
    return node;
}

// Tag attributes (02 §3.5, §5.3)

interface AttributeOptions {
    /** Values are simple values (rtexprvalue=false), not expressions. */
    simple?: boolean;
    /** Stop at a line break (the extra attributes of a single-attribute tag). */
    sameLine?: boolean;
}

/** `name [= value] [,]` pairs of the statement form, ending at anything else. */
function parseTagAttributes(ctx: ParserContext, options: AttributeOptions): Attribute[] {
    const attributes: Attribute[] = [];
    for (;;) {
        const mark = ctx.mark();
        ctx.skipTrivia("script");
        if ((options.sameLine && newlineBefore(ctx)) || tagIdentifierEnd(ctx, ctx.pos, true) === ctx.pos) {
            ctx.reset(mark);
            break;
        }
        attributes.push(parseTagAttribute(ctx, options.simple === true));
        const comma = ctx.mark();
        ctx.skipTrivia("script");
        if (ctx.peek() === ",") {
            ctx.take("punctuation", 1);
        } else {
            ctx.reset(comma);
        }
    }
    return attributes;
}

function parseTagAttribute(ctx: ParserContext, simple: boolean): Attribute {
    const nameStart = ctx.pos;
    ctx.take("attributeName", tagIdentifierEnd(ctx, ctx.pos, true) - ctx.pos);
    const attribute: Attribute = {
        kind: "Attribute",
        start: nameStart,
        end: ctx.pos,
        name: ctx.text.slice(nameStart, ctx.pos),
        nameStart,
        nameEnd: ctx.pos,
        implicit: false,
    };
    const before = ctx.mark();
    ctx.skipTrivia("script");
    if (ctx.peek() === "=" && ctx.peek(1) !== "=") {
        ctx.take("operator", 1);
        setValue(attribute, simple ? parseSimpleValue(ctx) : parseExpression(ctx));
    } else {
        ctx.reset(before);
    }
    return attribute;
}

/** A simple value (02 §3.5): a string, `#expression#`, or a bare word up to whitespace, `;` or `{`. */
function parseSimpleValue(ctx: ParserContext): Expression | UnquotedValue {
    ctx.skipTrivia("script");
    const c = ctx.peek();
    if (c === '"' || c === "'") {
        return parseExpression(ctx);
    }
    if (c === "#") {
        ctx.take("hash", 1);
        const expression = parseExpression(ctx, { hashEnd: true });
        if (ctx.peek() === "#") {
            ctx.take("hash", 1);
        } else {
            ctx.missing('"#"');
        }
        return expression;
    }
    const start = ctx.pos;
    let i = start;
    while (i < ctx.end) {
        const next = ctx.text.charCodeAt(i);
        if (isWhitespace(next) || next === 59 || next === 123) {
            break;
        }
        i++;
    }
    if (i === start) {
        return ctx.missing("a value");
    }
    ctx.take("unquotedValue", i - start);
    return { kind: "UnquotedValue", start, end: ctx.pos, text: ctx.text.slice(start, ctx.pos) };
}

/** An implicit attribute: a shorthand word of `property` or `param`, with an optional value. */
function implicitAttribute(name: DeclName, role: "name" | "type", value?: Expression): Attribute {
    const attribute: Attribute = {
        kind: "Attribute",
        start: name.start,
        end: value?.end ?? name.end,
        name: name.text,
        nameStart: name.start,
        nameEnd: name.end,
        implicit: true,
        role,
    };
    if (value) {
        attribute.value = value;
    }
    return attribute;
}

/**
 * Marks the valueless words that give the name and type of a property or param as implicit,
 * with their `role` (02 §4.15 step 5, §4.16): with neither known, two words are the type and the
 * name; one word is the name, or, for a param whose name is known, the type.
 */
function markPositional(
    attributes: readonly Attribute[],
    nameKnown: boolean,
    typeKnown: boolean,
    param: boolean,
): void {
    const valueless = attributes.filter((a) => !a.implicit && a.value === undefined);
    if (valueless.length === 0) {
        return;
    }
    const mark = (attribute: Attribute, role: "name" | "type") => {
        attribute.implicit = true;
        attribute.role = role;
    };
    if (!nameKnown && !typeKnown && valueless.length >= 2) {
        mark(valueless[0], "type");
        mark(valueless[1], "name");
    } else if (!nameKnown) {
        mark(valueless[0], "name");
    } else if (param && !typeKnown) {
        mark(valueless[0], "type");
    }
}

function hasNamed(attributes: readonly Attribute[], name: string): boolean {
    return attributes.some((a) => !a.implicit && a.value !== undefined && a.name.toLowerCase() === name);
}

// property (02 §4.15)

function parseProperty(ctx: ParserContext, doc: DocComment | undefined): ScriptTag | undefined {
    const mark = ctx.mark();
    const start = doc?.start ?? ctx.pos;
    ctx.take("keyword", 8);
    const keywordEnd = ctx.pos;
    const attributes: Attribute[] = [];
    ctx.skipTrivia("script");
    const type = scanDeclName(ctx, ctx.pos, true);
    const dottedType = type !== undefined && type.text.includes(".");
    if (type && dottedType) {
        takeSpan(ctx, type.end, "attributeName");
        attributes.push(implicitAttribute(type, "type"));
    }
    // The attributes end only at `;`, across lines (02 §4.15). Remember where each started, to
    // end a property that misses its `;` at the line where it went wrong.
    const starts: { mark: Mark; count: number; newline: boolean }[] = [];
    for (;;) {
        const before = ctx.mark();
        ctx.skipTrivia("script");
        if (tagIdentifierEnd(ctx, ctx.pos, true) === ctx.pos) {
            ctx.reset(before);
            break;
        }
        starts.push({ mark: before, count: attributes.length, newline: newlineBefore(ctx) });
        attributes.push(parseTagAttribute(ctx, true));
    }
    let end = terminator(ctx, { lineBreak: true });
    if (end === undefined) {
        if (attributes.length === 0) {
            ctx.reset(mark);
            return undefined;
        }
        const broken = starts.find((s) => s.newline);
        if (broken) {
            ctx.reset(broken.mark);
            attributes.length = broken.count;
        }
        end = Math.max(lastSignificantEnd(ctx), keywordEnd);
        ctx.error("expected", "expected ;", end, end);
    }
    markPositional(attributes, hasNamed(attributes, "name"), dottedType || hasNamed(attributes, "type"), false);
    return scriptTag(start, end, "property", "statement", attributes, undefined, doc);
}

// param (02 §4.16)

function parseParam(ctx: ParserContext): ScriptTag | undefined {
    const mark = ctx.mark();
    const start = ctx.pos;
    ctx.take("keyword", 5);
    ctx.skipTrivia("script");
    const attributes: Attribute[] = [];
    let headWords = 0;
    const first = scanDeclName(ctx, ctx.pos, true);
    if (first && !PARAM_ATTRIBUTES.has(first.text.toLowerCase())) {
        takeSpan(ctx, first.end, "attributeName");
        headWords = 1;
        const value = paramDefault(ctx);
        if (value) {
            attributes.push(implicitAttribute(first, "name", value));
        } else {
            const second = scanDeclName(ctx, triviaEnd(ctx, ctx.pos), true);
            if (second && !PARAM_ATTRIBUTES.has(second.text.toLowerCase())) {
                // Two words: the type, then the name (02 §4.16).
                attributes.push(implicitAttribute(first, "type"));
                ctx.skipTrivia("script");
                takeSpan(ctx, second.end, "attributeName");
                attributes.push(implicitAttribute(second, "name", paramDefault(ctx)));
                headWords = 2;
            } else {
                attributes.push(implicitAttribute(first, "name"));
            }
        }
    }
    attributes.push(...parseTagAttributes(ctx, {}));
    const end = terminator(ctx, { emptyBraces: true, lineBreak: true });
    if (end === undefined || attributes.length === 0) {
        // Lucee reads a failed param again as an expression: `param = 5;` assigns.
        ctx.reset(mark);
        return undefined;
    }
    markPositional(
        attributes,
        headWords > 0 || hasNamed(attributes, "name"),
        headWords === 2 || hasNamed(attributes, "type"),
        true,
    );
    return scriptTag(start, end, "param", "statement", attributes, undefined, undefined);
}

/** `= expression` after a param head word, or undefined (cursor unchanged). */
function paramDefault(ctx: ParserContext): Expression | undefined {
    const before = ctx.mark();
    ctx.skipTrivia("script");
    if (ctx.peek() === "=" && ctx.peek(1) !== "=") {
        ctx.take("operator", 1);
        return parseExpression(ctx);
    }
    ctx.reset(before);
    return undefined;
}

// Tags in script (02 §5)

/** What the parser knows about a script tag. */
interface ScriptTagInfo {
    /** Lower case, without `cf`. */
    name: string;
    form: "single" | "multiple";
    hasBody: boolean;
    /** The single attribute's name, lower case. */
    single?: string;
}

/**
 * The script tag named `name` (lower case, without `cf`), from `ctx.tags`. A tag with a script
 * form uses it. Any other known tag, except a core tag with no script form (02 §5.5), is read as
 * a multiple-attribute tag, as Lucee reads extension tags (`dump var=x;`). `_name` is a custom
 * tag.
 */
function scriptTagInfo(ctx: ParserContext, name: string): ScriptTagInfo | undefined {
    if (NO_SCRIPT_FORM.has(name)) {
        return undefined;
    }
    const syntax: TagSyntax | undefined = ctx.tags.get(`cf${name}`);
    if (!syntax) {
        return name.length > 1 && name.startsWith("_") ? { name, form: "multiple", hasBody: true } : undefined;
    }
    if (syntax.scriptBody) {
        return undefined;
    }
    const info: ScriptTagInfo = { name, form: syntax.script ?? "multiple", hasBody: syntax.bodyContent !== "empty" };
    if (syntax.scriptAttribute) {
        info.single = syntax.scriptAttribute.toLowerCase();
    }
    return info;
}

/** The statement form of a tag: `name attributes { … }` or `name value;` (02 §5.2, §5.3). */
function tryScriptTag(ctx: ParserContext, doc: DocComment | undefined): Statement | undefined {
    const length = ctx.identifierLength();
    if (length === 0) {
        return undefined;
    }
    const name = ctx.text.slice(ctx.pos, ctx.pos + length).toLowerCase();
    if (name === "break" || name === "continue") {
        return tryBreakContinue(ctx, name);
    }
    if (name === "import") {
        return tryImport(ctx);
    }
    if (tagIdentifierEnd(ctx, ctx.pos, false) !== ctx.pos + length) {
        return undefined;
    }
    const info = scriptTagInfo(ctx, name);
    if (!info) {
        return undefined;
    }
    return info.form === "single" ? trySingleTag(ctx, info) : tryMultipleTag(ctx, info, doc);
}

/** The doc comment a multiple-form or call-form tag takes: only inside a component (02 §6.3). */
function tagDocComment(ctx: ParserContext, doc: DocComment | undefined): DocComment | undefined {
    return ctx.flags.inComponent ? doc : undefined;
}

function tryMultipleTag(ctx: ParserContext, info: ScriptTagInfo, doc: DocComment | undefined): ScriptTag | undefined {
    const after = ctx.pos + info.name.length;
    const c = code(ctx, after);
    if (!(isWhitespace(c) || c === 59 || (c === 123 && info.hasBody))) {
        return undefined;
    }
    const next = char(ctx, spacesEnd(ctx, after));
    if (isWhitespace(c) && (next === "=" || next === "(")) {
        return undefined;
    }
    const mark = ctx.mark();
    const taken = tagDocComment(ctx, doc);
    const start = taken?.start ?? ctx.pos;
    ctx.take("keyword", info.name.length);
    const attributes = parseTagAttributes(ctx, {});
    const finish = parseTagEnd(ctx, info);
    // With no attribute, only a body, `;` or `{}` ends the tag: `query` alone on its line is a
    // variable, so `query` then `.newQuery()` on the next line is a call (02 §5.3 step 7).
    const ended = finish && (attributes.length > 0 || finish.body || /[;}]/.test(ctx.text[finish.end - 1] ?? ""));
    if (finish && ended) {
        return scriptTag(start, finish.end, info.name, "statement", attributes, finish.body, taken);
    }
    if (attributes.length === 0) {
        // Nothing tag-like was read: Lucee reads it again as an expression (02 §5.3 step 7).
        ctx.reset(mark);
        return undefined;
    }
    return scriptTag(start, expectTerminator(ctx, {}), info.name, "statement", attributes, undefined, taken);
}

/** The parses that are reading the value of a single-form tag (`trySingleTag`). */
const inSingleValue = new WeakSet<ParserContext>();

function trySingleTag(ctx: ParserContext, info: ScriptTagInfo): ScriptTag | undefined {
    const after = ctx.pos + info.name.length;
    const c = code(ctx, after);
    if (!(isWhitespace(c) || c === 59 || c === 125 || after >= ctx.end || (c === 123 && info.hasBody))) {
        return undefined;
    }
    const mark = ctx.mark();
    const start = ctx.pos;
    ctx.take("keyword", info.name.length);
    const beforeValue = ctx.mark();
    ctx.skipTrivia("script");
    let attributes: Attribute[] = [];
    // `throw (message="m")`: named attributes in parentheses (02 §5.2 step 4).
    const paren = ctx.peek() === "(";
    const nameStart = paren ? triviaEnd(ctx, ctx.pos + 1) : ctx.pos;
    const nameEnd = tagIdentifierEnd(ctx, nameStart, true);
    const eq = triviaEnd(ctx, nameEnd);
    const named = nameEnd > nameStart && char(ctx, eq) === "=" && char(ctx, eq + 1) !== "=";
    const quoted = "\"'".includes(char(ctx, triviaEnd(ctx, eq + 1)) || "x");
    if (paren && named && quoted) {
        ctx.take("punctuation", 1);
        attributes = parseTagAttributes(ctx, {});
        ctx.skipTrivia("script");
        if (ctx.peek() === ")") {
            ctx.take("punctuation", 1);
        } else {
            ctx.missing('")"');
        }
    } else if (!paren && named && (quoted || ctx.text.slice(ctx.pos, nameEnd).toLowerCase() !== info.single)) {
        // Named attributes: the multiple form (LDEV-2133).
        ctx.reset(beforeValue);
        attributes = parseTagAttributes(ctx, {});
    } else if (info.single !== undefined) {
        const next = ctx.peek();
        const required = REQUIRED_SINGLE.has(info.name);
        // An optional value must start on the keyword's line (02 §5.2 step 4).
        const over =
            ctx.eof ||
            next === ";" ||
            next === "}" ||
            atScriptEnd(ctx) ||
            (next === "{" && info.name !== "throw") ||
            (!required && newlineBefore(ctx));
        if (!over) {
            if (next === "=" || next === "+" || next === "-") {
                ctx.reset(mark);
                return undefined;
            }
            const errors = ctx.errors.length;
            const outer = inSingleValue.has(ctx);
            inSingleValue.add(ctx);
            const value = parseExpression(ctx);
            if (!outer) {
                inSingleValue.delete(ctx);
            }
            // An error in the value: Lucee reads the statement again as an expression, so
            // `throw (type=(t), message="m")` is a call of throw() (02 §5.2 step 8). Only the
            // outermost tag does, so nested ones can't make the parse exponential.
            if (!outer && next === "(" && ctx.errors.length > errors) {
                ctx.reset(mark);
                return undefined;
            }
            attributes.push({
                kind: "Attribute",
                start: value.start,
                end: value.end,
                name: info.single,
                nameStart: value.start,
                nameEnd: value.start,
                value,
                implicit: true,
            });
            // LDEV-3069: more named attributes on the same line.
            attributes.push(...parseTagAttributes(ctx, { sameLine: true }));
        } else if (required) {
            ctx.reset(mark);
            return undefined;
        } else {
            ctx.reset(beforeValue);
        }
    } else {
        ctx.reset(beforeValue);
    }
    const finish = parseTagEnd(ctx, info);
    if (finish) {
        return scriptTag(start, finish.end, info.name, "statement", attributes, finish.body, undefined);
    }
    if (attributes.length === 0) {
        ctx.reset(mark);
        return undefined;
    }
    return scriptTag(start, expectTerminator(ctx, {}), info.name, "statement", attributes, undefined, undefined);
}

/** The body or terminator of a tag (02 §5.4); undefined (nothing reported) when neither follows. */
function parseTagEnd(ctx: ParserContext, info: ScriptTagInfo): { end: number; body?: Block } | undefined {
    if (info.hasBody) {
        const before = ctx.mark();
        ctx.skipTrivia("script");
        if (ctx.peek() === "{") {
            const body = parseBlockIn(ctx, "other");
            return { end: body.end, body };
        }
        ctx.reset(before);
    }
    const end = terminator(ctx, { emptyBraces: !info.hasBody, lineBreak: true });
    return end === undefined ? undefined : { end };
}

function scriptTag(
    start: number,
    end: number,
    name: string,
    form: "statement" | "call",
    attributes: Attribute[],
    body: Block | undefined,
    doc: DocComment | undefined,
    args?: Argument[],
): ScriptTag {
    const node: ScriptTag = { kind: "ScriptTag", start, end, name, form, attributes };
    if (args) {
        node.arguments = args;
    }
    if (body) {
        node.body = body;
    }
    if (doc) {
        node.docComment = doc;
    }
    return node;
}

/** `break [label]` and `continue [label]`; the label must be on the same line (02 §4.19). */
function tryBreakContinue(ctx: ParserContext, name: "break" | "continue"): Break | Continue | undefined {
    const after = ctx.pos + name.length;
    const c = code(ctx, after);
    if (!(isWhitespace(c) || c === 59 || c === 125 || after >= ctx.end)) {
        return undefined;
    }
    const mark = ctx.mark();
    const start = ctx.pos;
    ctx.take("keyword", name.length);
    const beforeLabel = ctx.mark();
    ctx.skipTrivia("script");
    const next = ctx.peek();
    if (next === "=" || next === "+" || next === "-") {
        ctx.reset(mark);
        return undefined;
    }
    let label: string | undefined;
    const length = ctx.identifierLength();
    if (length > 0 && !newlineBefore(ctx)) {
        label = ctx.text.slice(ctx.pos, ctx.pos + length);
        ctx.take("identifier", length);
    } else {
        ctx.reset(beforeLabel);
    }
    let end = terminator(ctx, { emptyBraces: true, lineBreak: true });
    if (end === undefined) {
        if (label === undefined) {
            ctx.reset(mark);
            return undefined;
        }
        end = expectTerminator(ctx, {});
    }
    const node: Break | Continue = name === "break" ? { kind: "Break", start, end } : { kind: "Continue", start, end };
    if (label !== undefined) {
        node.label = label;
    }
    return node;
}

/** `import path;` (02 §4.17). The named form `import taglib=… prefix=…;` is a tag. */
function tryImport(ctx: ParserContext): Import | ScriptTag | undefined {
    const after = ctx.pos + 6;
    const c = code(ctx, after);
    if (!(isWhitespace(c) || c === 59 || c === 125 || after >= ctx.end)) {
        return undefined;
    }
    const mark = ctx.mark();
    const start = ctx.pos;
    ctx.take("keyword", 6);
    ctx.skipTrivia("script");
    // A value starting with `=`, `+` or `-` isn't the tag: `import = 1` is an expression (02 §5.2).
    const first = ctx.peek();
    if (first === "=" || first === "+" || first === "-") {
        ctx.reset(mark);
        return undefined;
    }
    const nameEnd = tagIdentifierEnd(ctx, ctx.pos, false);
    if (nameEnd > ctx.pos && char(ctx, triviaEnd(ctx, nameEnd)) === "=") {
        const attributes = parseTagAttributes(ctx, { simple: true });
        const end = expectTerminator(ctx, { emptyBraces: true, lineBreak: true });
        return scriptTag(start, end, "import", "statement", attributes, undefined, undefined);
    }
    // The path is a simple value: a string, or the bare text up to whitespace, `;` or `{`.
    const q = ctx.peek();
    const close = q === '"' || q === "'" ? quotedEnd(ctx, ctx.pos) : -1;
    let pathStart: number;
    let pathEnd: number;
    if (close > 0) {
        pathStart = ctx.pos + 1;
        pathEnd = close - 1;
        takeSpan(ctx, close, "stringText");
    } else {
        let i = ctx.pos;
        while (i < ctx.end) {
            const next = ctx.text.charCodeAt(i);
            if (isWhitespace(next) || next === 59 || next === 123 || next === 125) {
                break;
            }
            i++;
        }
        if (i === ctx.pos) {
            ctx.reset(mark);
            return undefined;
        }
        pathStart = ctx.pos;
        pathEnd = i;
        ctx.take("unquotedValue", i - ctx.pos);
    }
    const end = expectTerminator(ctx, { emptyBraces: true, lineBreak: true });
    return { kind: "Import", start, end, path: ctx.text.slice(pathStart, pathEnd), pathStart, pathEnd };
}

/** The call form `cfname(attributes) { … }` (02 §5.4). */
function tryCallTag(ctx: ParserContext, doc: DocComment | undefined): ScriptTag | undefined {
    if (!ctx.at("cf")) {
        return undefined;
    }
    const nameEnd = tagIdentifierEnd(ctx, ctx.pos + 2, true);
    if (nameEnd === ctx.pos + 2 || isIdentifierPart(code(ctx, nameEnd))) {
        return undefined;
    }
    const info = scriptTagInfo(ctx, ctx.text.slice(ctx.pos + 2, nameEnd).toLowerCase());
    if (!info) {
        return undefined;
    }
    const mark = ctx.mark();
    const taken = tagDocComment(ctx, doc);
    const start = taken?.start ?? ctx.pos;
    ctx.take("keyword", nameEnd - ctx.pos);
    const beforeParen = ctx.mark();
    ctx.skipTrivia("script");
    let args: Argument[] = [];
    if (ctx.peek() === "(") {
        ctx.take("punctuation", 1);
        args = parseCallArguments(ctx);
        expect(ctx, ")");
    } else if (ctx.eof || ctx.peek() === ";" || ctx.peek() === "}" || atScriptEnd(ctx)) {
        // No attributes: only before `;`, `}` or the end; a line break is not enough.
        ctx.reset(beforeParen);
    } else {
        ctx.reset(mark);
        return undefined;
    }
    const finish = parseTagEnd(ctx, info);
    const end = finish?.end ?? expectTerminator(ctx, {});
    return scriptTag(start, end, info.name, "call", [], finish?.body, taken, args);
}

/** `name=value`, `name:value` or `name`, with optional commas, up to `)`. */
function parseCallArguments(ctx: ParserContext): Argument[] {
    const args: Argument[] = [];
    for (;;) {
        ctx.skipTrivia("script");
        const c = ctx.peek();
        if (ctx.eof || c === ")" || c === "{" || c === ";" || c === "}" || atScriptEnd(ctx)) {
            break;
        }
        const nameEnd = tagIdentifierEnd(ctx, ctx.pos, false);
        if (nameEnd === ctx.pos) {
            const stop = (s: ParserContext) => {
                const next = s.peek();
                return next === "," || next === ")" || next === ";" || next === "{" || next === "}" || atScriptEnd(s);
            };
            ctx.recover(stop, { atLeastOne: true });
        } else {
            const nameStart = ctx.pos;
            ctx.take("attributeName", nameEnd - nameStart);
            const name = ctx.text.slice(nameStart, nameEnd);
            const before = ctx.mark();
            ctx.skipTrivia("script");
            const separator = ctx.peek();
            if ((separator === "=" && ctx.peek(1) !== "=") || (separator === ":" && ctx.peek(1) !== ":")) {
                ctx.take("operator", 1);
                const value = parseExpression(ctx);
                const end = Math.max(value.end, nameEnd);
                args.push({ kind: "Argument", start: nameStart, end, name, nameStart, separator, value });
            } else {
                ctx.reset(before);
                // A valueless attribute is a positional argument.
                const value: Identifier = { kind: "Identifier", start: nameStart, end: nameEnd, name };
                args.push({ kind: "Argument", start: nameStart, end: nameEnd, value });
            }
        }
        const comma = ctx.mark();
        ctx.skipTrivia("script");
        if (ctx.peek() === ",") {
            ctx.take("punctuation", 1);
        } else {
            ctx.reset(comma);
        }
    }
    return args;
}

// Expression statements (02 §4.18)

/** `word` and whitespace at the cursor, followed by an identifier (a member modifier). */
function modifierAt(ctx: ParserContext, word: string): boolean {
    return keywordSpaceAt(ctx, ctx.pos, word) && isIdentifierStart(code(ctx, triviaEnd(ctx, ctx.pos + word.length)));
}

function parseExpressionStatement(ctx: ParserContext, where: Where): Statement | undefined {
    const start = ctx.pos;
    let access: string | undefined;
    const modifiers: string[] = [];
    if (where === "component" || where === "static") {
        // [final] [private|package|public] [final]
        if (modifierAt(ctx, "final")) {
            modifiers.push("final");
            ctx.take("keyword", 5);
            ctx.skipTrivia("script");
        }
        const word = ACCESS.find((w) => modifierAt(ctx, w));
        if (word) {
            if (word === "remote") {
                ctx.error("unexpected", "remote is only for functions", ctx.pos, ctx.pos + 6);
            }
            access = word;
            ctx.take("keyword", word.length);
            ctx.skipTrivia("script");
        }
        if (modifiers.length === 0 && modifierAt(ctx, "final")) {
            modifiers.push("final");
            ctx.take("keyword", 5);
            ctx.skipTrivia("script");
        }
    }
    const hasModifiers = access !== undefined || modifiers.length > 0;
    if (!hasModifiers && atVar(ctx)) {
        ctx.take("keyword", 3);
        const node = varStatement(start, parseExpression(ctx));
        node.end = Math.max(node.end, expectTerminator(ctx, { lineBreak: true }));
        return node;
    }
    const mark = ctx.mark();
    const before = ctx.pos;
    const expression = parseExpression(ctx);
    if (ctx.pos === before && expression.kind === "Missing" && !hasModifiers) {
        // Nothing here starts an expression: the caller skips it with one `unexpected` error.
        ctx.reset(mark);
        return undefined;
    }
    if (
        hasModifiers &&
        expression.kind !== "Assignment" &&
        expression.kind !== "ErrorNode" &&
        expression.kind !== "Missing"
    ) {
        ctx.error("expected", "expected an assignment after a member modifier", expression.start, expression.end);
    }
    const end = expectTerminator(ctx, { lineBreak: true });
    const node: ExpressionStatement = {
        kind: "ExpressionStatement",
        start,
        end: Math.max(end, expression.end),
        expression,
    };
    if (access !== undefined) {
        node.access = access;
    }
    if (modifiers.length > 0) {
        node.modifiers = modifiers;
    }
    return node;
}
