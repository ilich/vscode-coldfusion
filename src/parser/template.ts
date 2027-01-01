// Templates: text, tags and `#…#` output (docs/parser/lucee-behaviour/01-tags.md).
//
// The open tags are an explicit stack, not recursion, so deep nesting can't overflow the call
// stack, and any number of open tags parses: free-body tags left open only in case an end tag
// comes cost nothing. The limit is on the tree: a tag that would hold more than `MAX_DEPTH`
// nested tags, once closed, keeps its body as one error node, with one `tooDeep` error.

import type {
    Attribute,
    Comment,
    EndTag,
    ErrorNode,
    Expression,
    Interpolation,
    Output,
    Statement,
    StringLiteral,
    StringText,
    Tag,
    TemplateNode,
    Text,
    UnquotedValue,
} from "./ast";
import {
    MAX_DEPTH,
    isIdentifierStart,
    scanCfmlComment,
    type ContextFlags,
    type ParserContext,
    type RegionEntry,
} from "./context";
import { parseExpression } from "./expressions";
import { parseScript } from "./statements";

/** How a tag's body is read. */
type BodyRule = "empty" | "free" | "must" | "tagdependent";

/** What the parser needs to know about a tag. */
interface TagInfo {
    body: BodyRule;
    /** The body is CFScript (cfscript). */
    script: boolean;
    /** The attribute is one expression (cfset, cfif …). */
    expression: boolean;
    /** `#…#` is live in the body (body-rtexprvalue). */
    hashes: boolean;
}

/** Tags whose body turns hashes on (body-rtexprvalue in core-base.tld, 01 §4.11). */
const HASH_TAGS: ReadonlySet<string> = new Set(["cfoutput", "cfquery", "cfobjectcache"]);

/** Tags that turn hashes on when their `output` attribute is the literal true (01 §5.3). */
const OUTPUT_TAGS: ReadonlySet<string> = new Set(["cfcomponent", "cffunction"]);

/** Tags with a default attribute, which takes a value written without a name (01 §4.5, step 5). */
const DEFAULT_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
    ["cfflush", "throwonerror"],
    ["cfhtmlhead", "force"],
    ["cflog", "application"],
    ["cfluceeai", "throwonerror"],
]);

/** An open tag, or the root. */
interface Frame {
    /** Undefined for the root. */
    tag: Tag | undefined;
    /**
     * Shared by every frame of a region: a frame's body is `body.slice(from)`, as its nodes come
     * after those of the frames below it. An implicit close leaves them there, as siblings.
     */
    body: TemplateNode[];
    from: number;
    /** The height of the tallest tag in the body, in tags; 0 with none. */
    height: number;
    rule: "must" | "free";
    /** Where the start tag ends: the end of an implicitly closed tag. */
    startTagEnd: number;
    /** The flags to restore when the tag closes. */
    flags: ContextFlags;
    /** The start tag wasn't closed, which was reported; a missing end tag isn't reported again. */
    reported: boolean;
    /** The state at the tag's start, recorded when its end tag closes it (`RegionState`). */
    entry?: RegionEntry;
}

/** A tag name found after `<` or `</`. */
interface TagName {
    /** Lower case, with the prefix. */
    name: string;
    nameStart: number;
    nameEnd: number;
    /** From a `cfimport` prefix. */
    imported: boolean;
}

function isTagNameStart(c: number): boolean {
    return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
}

/** Letters, digits, `_`, `-` and `:` (01 §2.3). */
function isTagNamePart(c: number): boolean {
    return isTagNameStart(c) || (c >= 48 && c <= 57) || c === 45 || c === 58;
}

/** Space, tab, CR or LF: Lucee's whitespace (01 §2.1). */
function isWhitespace(c: number): boolean {
    return c === 32 || c === 9 || c === 10 || c === 13;
}

/** True when lower-case `s` is at `at`, ignoring ASCII case. */
function startsWithIgnoreCase(text: string, at: number, end: number, s: string): boolean {
    if (at + s.length > end) {
        return false;
    }
    for (let k = 0; k < s.length; k++) {
        const c = text.charCodeAt(at + k);
        if ((c >= 65 && c <= 90 ? c + 32 : c) !== s.charCodeAt(k)) {
            return false;
        }
    }
    return true;
}

/** The end of the tag name (identifier) starting at `at`, or `at` if there is none. */
function tagNameEnd(text: string, at: number, end: number): number {
    if (at >= end || !isTagNameStart(text.charCodeAt(at))) {
        return at;
    }
    let i = at + 1;
    while (i < end && isTagNamePart(text.charCodeAt(i))) {
        i++;
    }
    return i;
}

/**
 * The tag name at `at` (just after `<` or `</`): a `cfimport` prefix first, in the order they
 * were added, then `cf` (01 §4.4). An empty prefix matches any name that doesn't start with `cf`
 * (docs/parser/deviations.md).
 */
function readTagName(ctx: ParserContext, at: number): TagName | undefined {
    const { text, end } = ctx;
    for (const prefix of ctx.tagPrefixes) {
        if (prefix === "") {
            const nameEnd = tagNameEnd(text, at, end);
            if (nameEnd > at && !startsWithIgnoreCase(text, at, end, "cf")) {
                return { name: text.slice(at, nameEnd).toLowerCase(), nameStart: at, nameEnd, imported: true };
            }
        } else if (startsWithIgnoreCase(text, at, end, `${prefix}:`)) {
            const nameEnd = tagNameEnd(text, at + prefix.length + 1, end);
            if (nameEnd > at + prefix.length + 1) {
                return { name: text.slice(at, nameEnd).toLowerCase(), nameStart: at, nameEnd, imported: true };
            }
        }
    }
    if (startsWithIgnoreCase(text, at, end, "cf")) {
        const nameEnd = tagNameEnd(text, at + 2, end);
        if (nameEnd > at + 2) {
            return { name: text.slice(at, nameEnd).toLowerCase(), nameStart: at, nameEnd, imported: false };
        }
    }
    return undefined;
}

/** What starts at a `<`: a comment, a start tag or an end tag. */
type Markup = { type: "comment" } | { type: "start" | "end"; tagName: TagName };

function markupAt(ctx: ParserContext, at: number): Markup | undefined {
    const { text, end } = ctx;
    if (at >= end || text.charCodeAt(at) !== 60) {
        return undefined;
    }
    if (at + 5 <= end && text.startsWith("<!---", at)) {
        return { type: "comment" };
    }
    if (at + 1 < end && text.charCodeAt(at + 1) === 47) {
        const tagName = readTagName(ctx, at + 2);
        return tagName ? { type: "end", tagName } : undefined;
    }
    const tagName = readTagName(ctx, at + 1);
    return tagName ? { type: "start", tagName } : undefined;
}

/** True when a start or end tag begins at the cursor (so a start tag before it isn't closed). */
function atTag(ctx: ParserContext): boolean {
    const markup = markupAt(ctx, ctx.pos);
    return markup !== undefined && markup.type !== "comment";
}

function tagInfo(ctx: ParserContext, tagName: TagName): TagInfo {
    const { name } = tagName;
    if (tagName.imported) {
        return { body: "free", script: false, expression: false, hashes: false };
    }
    const syntax = ctx.tags.get(name);
    if (syntax) {
        return {
            body: syntax.bodyContent,
            script: syntax.scriptBody === true,
            expression: syntax.expressionAttribute === true,
            hashes: HASH_TAGS.has(name),
        };
    }
    // cfx_ tags have no body; cf_ custom tags and unknown tags have a free one (01 §4.4).
    return {
        body: name.startsWith("cfx_") ? "empty" : "free",
        script: false,
        expression: false,
        hashes: HASH_TAGS.has(name),
    };
}

/** The text of a value known at parse time: a string without `#…#`, or an unquoted value. */
function constantValue(value: Attribute["value"]): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value.kind === "UnquotedValue") {
        return value.text;
    }
    if (value.kind === "StringLiteral" && value.parts.every((part) => part.kind === "StringText")) {
        return value.parts.map((part) => (part as StringText).value).join("");
    }
    return undefined;
}

function attribute(tag: Tag, name: string): Attribute | undefined {
    return tag.attributes.find((a) => a.name.toLowerCase() === name);
}

/** True at `>` or at `/`, optional whitespace, `>`. */
function atTagClose(ctx: ParserContext): boolean {
    const c = ctx.peek();
    if (c === ">") {
        return true;
    }
    if (c !== "/") {
        return false;
    }
    let i = ctx.pos + 1;
    while (i < ctx.end && isWhitespace(ctx.text.charCodeAt(i))) {
        i++;
    }
    return i < ctx.end && ctx.text.charCodeAt(i) === 62;
}

/**
 * `#expression#` at the cursor, which is on the first `#`. `tagEnd`: `>` ends the expression, as
 * in template text (01 §4.3).
 */
function parseHashed(ctx: ParserContext, tagEnd: boolean): Expression {
    ctx.take("hash", 1);
    const expression = ctx.withFlags({ inHash: true }, () => parseExpression(ctx, { hashEnd: true, tagEnd }));
    // Whitespace, line breaks included, and comments may come before the closing `#` (03 §6.1).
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

/** Per parse: the offsets of every `"` and of every `'` in the text, in order, found once. */
const quoteOffsets = new WeakMap<ParserContext, { '"': number[]; "'": number[] }>();

/**
 * True when no `quote` follows `at` in the region, so a string opened at `at` can't close. A
 * binary search, so the many region ends of a file of tag islands don't each rescan the text.
 */
function noQuoteAfter(ctx: ParserContext, at: number, quote: '"' | "'"): boolean {
    let offsets = quoteOffsets.get(ctx);
    if (offsets === undefined) {
        offsets = { '"': [], "'": [] };
        const { text } = ctx;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (c === '"' || c === "'") {
                offsets[c].push(i);
            }
        }
        quoteOffsets.set(ctx, offsets);
    }
    // The first offset after `at`.
    const list = offsets[quote];
    let low = 0;
    let high = list.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (list[mid] <= at) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low === list.length || list[low] >= ctx.end;
}

/**
 * True when the value opened at `start` closes on a later line, right before a name that runs
 * into another quote of its kind (an attribute's value, once a quote is missing:
 * `type="struct>⏎<cffunction name="init">` closes before `init"`). Valid markup doesn't do that:
 * `a="x⏎y"b="z"` is followed by `b=`.
 */
function quoteSwapped(ctx: ParserContext, start: number, quote: string): boolean {
    const { text } = ctx;
    let i = start + 1;
    let multiLine = false;
    while (i < ctx.end) {
        const c = text[i];
        if (c === "\n" || c === "\r") {
            multiLine = true;
            break;
        }
        if (c === quote) {
            if (text[i + 1] !== quote) {
                return false;
            }
            i++;
        }
        i++;
    }
    if (!multiLine) {
        return false;
    }
    const close = text.indexOf(quote, i);
    if (close < 0) {
        return false;
    }
    let j = close + 1;
    while (j < ctx.end && isTagNamePart(text.charCodeAt(j))) {
        j++;
    }
    return j > close + 1 && j < ctx.end && text[j] === quote;
}

/**
 * A quoted attribute value at the cursor: a doubled quote is a quote, `##` is `#`, and `#…#` is
 * an interpolation. Nothing after the closing quote belongs to it (01 §4.5).
 *
 * A string that can't close (no quote of its kind follows) ends at the end of its line, with an
 * error, so the tags after it still parse.
 */
function parseQuoted(ctx: ParserContext): StringLiteral {
    const { text, end } = ctx;
    const start = ctx.pos;
    const quote = ctx.peek() === "'" ? "'" : '"';
    let toLineEnd = noQuoteAfter(ctx, start, quote);
    if (!toLineEnd && (ctx.errorPending || quoteSwapped(ctx, start, quote))) {
        // A missing quote swaps what is a value and what is markup for the rest of the file;
        // keep the value to its line (recovery, docs/parser/deviations.md).
        toLineEnd = true;
    }
    ctx.take("stringQuote", 1);
    const parts: (StringText | Interpolation)[] = [];
    for (;;) {
        let i = ctx.pos;
        let value = "";
        while (i < end) {
            const c = text[i];
            if (toLineEnd && (c === "\n" || c === "\r")) {
                break;
            }
            if (c === quote || c === "#") {
                if (i + 1 < end && text[i + 1] === c) {
                    value += c;
                    i += 2;
                    continue;
                }
                break;
            }
            value += c;
            i++;
        }
        if (i > ctx.pos) {
            const textStart = ctx.pos;
            ctx.take("stringText", i - textStart);
            parts.push({ kind: "StringText", start: textStart, end: ctx.pos, value });
        }
        const next = ctx.peek();
        if (ctx.eof || next === "\n" || next === "\r") {
            ctx.error("unclosed", "unclosed string", start, start + 1);
            break;
        }
        if (next === quote) {
            ctx.take("stringQuote", 1);
            break;
        }
        const hashStart = ctx.pos;
        const expression = parseHashed(ctx, false);
        parts.push({ kind: "Interpolation", start: hashStart, end: ctx.pos, expression });
    }
    return { kind: "StringLiteral", start, end: ctx.pos, quote, parts };
}

/** An attribute value at the cursor, after `=` and trivia (01 §4.5). */
function parseAttributeValue(ctx: ParserContext): Expression | UnquotedValue {
    if (ctx.eof || atTagClose(ctx) || atTag(ctx)) {
        return ctx.missing("an attribute value");
    }
    if (!ctx.options.unquotedAttributeAsString) {
        return ctx.withFlags({ inTagAttribute: true }, () => parseExpression(ctx, { tagEnd: true }));
    }
    const c = ctx.peek();
    if (c === '"' || c === "'") {
        return parseQuoted(ctx);
    }
    if (c === "#") {
        return parseHashed(ctx, false);
    }
    // Unquoted: up to whitespace, `>` or `/>`.
    const { text, end } = ctx;
    const start = ctx.pos;
    let i = start;
    let bad = -1;
    while (i < end) {
        const code = text.charCodeAt(i);
        if (isWhitespace(code) || code === 62 || (code === 47 && i + 1 < end && text.charCodeAt(i + 1) === 62)) {
            break;
        }
        if (bad < 0 && (code === 34 || code === 39 || code === 35)) {
            bad = i;
        }
        i++;
    }
    if (bad >= 0) {
        ctx.error("unexpected", `unexpected ${JSON.stringify(text[bad])} in an unquoted value`, bad, bad + 1);
    }
    ctx.take("unquotedValue", i - start);
    return { kind: "UnquotedValue", start, end: ctx.pos, text: text.slice(start, i) };
}

/** Where skipped text in a start tag stops: whitespace, the end of the tag, or the next tag. */
function stopInStartTag(ctx: ParserContext): boolean {
    const c = ctx.text.charCodeAt(ctx.pos);
    return isWhitespace(c) || c === 62 || c === 47 || atTag(ctx);
}

/** Reads `name=value` attributes up to the end of the start tag (01 §4.5). */
function parseAttributes(ctx: ParserContext, tag: Tag): void {
    const defaultAttribute = DEFAULT_ATTRIBUTES.get(tag.name);
    let defaultUsed = false;
    for (;;) {
        ctx.skipTrivia("tag");
        if (ctx.eof || atTagClose(ctx) || atTag(ctx)) {
            return;
        }
        const c = ctx.text.charCodeAt(ctx.pos);
        if (isTagNameStart(c)) {
            const nameStart = ctx.pos;
            const nameEnd = tagNameEnd(ctx.text, nameStart, ctx.end);
            ctx.take("attributeName", nameEnd - nameStart);
            const attr: Attribute = {
                kind: "Attribute",
                start: nameStart,
                end: nameEnd,
                name: ctx.text.slice(nameStart, nameEnd),
                nameStart,
                nameEnd,
                implicit: false,
            };
            const mark = ctx.mark();
            ctx.skipTrivia("tag");
            if (ctx.peek() === "=") {
                ctx.take("operator", 1);
                ctx.skipTrivia("tag");
                attr.value = parseAttributeValue(ctx);
                attr.end = ctx.pos;
            } else {
                ctx.reset(mark);
            }
            tag.attributes.push(attr);
        } else if (defaultAttribute !== undefined && !defaultUsed && (c === 34 || c === 39 || c === 35)) {
            defaultUsed = true;
            const start = ctx.pos;
            const value = parseAttributeValue(ctx);
            tag.attributes.push({
                kind: "Attribute",
                start,
                end: ctx.pos,
                name: defaultAttribute,
                nameStart: start,
                nameEnd: start,
                value,
                implicit: true,
            });
        } else {
            // The skipped text stays inside the tag's range, as error tokens, with no node.
            ctx.recover(stopInStartTag, { atLeastOne: true });
        }
    }
}

/** Reads the one-expression attribute of cfset, cfif and the like (01 §4.6). */
function parseExpressionAttribute(ctx: ParserContext, tag: Tag): void {
    ctx.skipTrivia("tag");
    if (ctx.eof || atTagClose(ctx) || atTag(ctx)) {
        return;
    }
    // `<cfset var x = 1>` declares a local variable; `var = 1` and `var.x` are variables.
    if (tag.name === "cfset" && ctx.atWord("var")) {
        const after = ctx.pos + 3;
        let i = after;
        while (i < ctx.end && isWhitespace(ctx.text.charCodeAt(i))) {
            i++;
        }
        if (i > after && i < ctx.end && isIdentifierStart(ctx.text.charCodeAt(i))) {
            ctx.take("keyword", 3);
            ctx.skipTrivia("tag");
            tag.declaresVar = true;
        }
    }
    tag.expression = ctx.withFlags({ inTagAttribute: true }, () => parseExpression(ctx, { tagEnd: true }));
    // The expression's own comments may come before the `>`: `<cfset x = f() /* note */ >` (01 §4.1).
    const mark = ctx.mark();
    ctx.skipTrivia("script");
    if (!atTagClose(ctx)) {
        ctx.reset(mark);
        ctx.skipTrivia("tag");
    }
    if (!ctx.eof && !atTagClose(ctx) && !atTag(ctx)) {
        // The skipped text stays inside the tag's range, as error tokens, with no node.
        ctx.recover((c) => c.peek() === ">" || atTagClose(c) || atTag(c), { atLeastOne: true });
    }
}

/** `<cfwhile condition="…">`, or `<cfwhile expression>` when that doesn't parse (01 §4.5). */
function parseWhileAttributes(ctx: ParserContext, tag: Tag): void {
    const mark = ctx.mark();
    parseAttributes(ctx, tag);
    if (ctx.errors.length === mark.errors && attribute(tag, "condition") !== undefined) {
        return;
    }
    ctx.reset(mark);
    tag.attributes = [];
    parseExpressionAttribute(ctx, tag);
}

/**
 * Ends the start tag: `>`, or `/` and `>` (self-closing). Returns false, with an error, when the
 * start tag isn't closed.
 */
function closeStartTag(ctx: ParserContext, tag: Tag): boolean {
    if (ctx.peek() === ">") {
        ctx.take("tagClose", 1);
        return true;
    }
    if (atTagClose(ctx)) {
        const close = ctx.text.indexOf(">", ctx.pos);
        ctx.take("tagClose", close + 1 - ctx.pos);
        tag.selfClosing = true;
        return true;
    }
    ctx.error("unclosed", `the start tag <${tag.name}> is not closed`, tag.start, tag.nameEnd);
    return false;
}

/** `</name>` at the cursor, whose name `readTagName()` found. */
function parseEndTag(ctx: ParserContext, tagName: TagName): EndTag {
    const start = ctx.pos;
    ctx.take("tagOpen", 2);
    ctx.take("tagName", tagName.nameEnd - tagName.nameStart);
    let i = ctx.pos;
    while (i < ctx.end && isWhitespace(ctx.text.charCodeAt(i))) {
        i++;
    }
    if (i < ctx.end && ctx.text.charCodeAt(i) === 62) {
        ctx.skipTrivia("tag");
        ctx.take("tagClose", 1);
    } else {
        ctx.error("expected", `expected ">" to close </${tagName.name}>`, ctx.pos, ctx.pos);
    }
    return {
        kind: "EndTag",
        start,
        end: ctx.pos,
        name: tagName.name,
        nameStart: tagName.nameStart,
        nameEnd: tagName.nameEnd,
    };
}

/** The name of the end tag `</name…` at `at`, or undefined. */
function endTagAt(ctx: ParserContext, at: number, name: string): TagName | undefined {
    const markup = markupAt(ctx, at);
    return markup?.type === "end" && markup.tagName.name === name ? markup.tagName : undefined;
}

/** The body of cfscript: statements up to `</cfscript>` (01 §4.10). */
function parseScriptBody(ctx: ParserContext, tag: Tag): void {
    const script: Statement[] = parseScript(ctx, "</cfscript>");
    tag.script = script;
    for (;;) {
        const endName = endTagAt(ctx, ctx.pos, tag.name);
        if (endName) {
            tag.endTag = parseEndTag(ctx, endName);
            return;
        }
        // At the end, or at a tag the script stopped at (its end tag is damaged), the body ends.
        if (ctx.eof || atTag(ctx)) {
            ctx.error("unclosed", `<${tag.name}> has no end tag`, tag.start, tag.nameEnd);
            return;
        }
        const skipped = ctx.recover((c) => endTagAt(c, c.pos, tag.name) !== undefined, { atLeastOne: true });
        if (skipped) {
            script.push(skipped);
        }
    }
}

/** A tag-dependent body that isn't script: raw text up to the end tag. */
function parseRawBody(ctx: ParserContext, tag: Tag): void {
    const body: TemplateNode[] = [];
    tag.body = body;
    const start = ctx.pos;
    let i = start;
    while (i < ctx.end && endTagAt(ctx, i, tag.name) === undefined) {
        i++;
    }
    if (i > start) {
        ctx.take("text", i - start);
        body.push({ kind: "Text", start, end: ctx.pos });
    }
    const endName = endTagAt(ctx, ctx.pos, tag.name);
    if (endName) {
        tag.endTag = parseEndTag(ctx, endName);
    } else {
        ctx.error("unclosed", `<${tag.name}> has no end tag`, tag.start, tag.nameEnd);
    }
}

/** `<cfimport prefix="p" taglib="…">` makes `<p:name>` a custom tag for the rest of the file. */
function addImport(ctx: ParserContext, tag: Tag): void {
    const prefix = constantValue(attribute(tag, "prefix")?.value);
    if (prefix === undefined || attribute(tag, "taglib") === undefined) {
        return;
    }
    const name = prefix.trim().toLowerCase();
    if (!ctx.tagPrefixes.includes(name)) {
        ctx.tagPrefixes.push(name);
    }
}

/**
 * Parses template nodes until `until(ctx)` is true or the region ends. Tags still open then are
 * closed: a free-body tag implicitly (its body becomes its siblings), any other with an error.
 *
 * `until` is asked at each offset from the cursor on, once, before anything is parsed: the
 * template ends at the first offset where it holds, wherever that is (in text, inside a tag, a
 * string, a comment or a cfscript body), so nothing reads past it.
 */
export function parseTemplate(ctx: ParserContext, until: (ctx: ParserContext) => boolean): TemplateNode[] {
    const start = ctx.pos;
    let limit = start;
    while (limit < ctx.end) {
        ctx.pos = limit;
        if (until(ctx)) {
            break;
        }
        limit++;
    }
    ctx.pos = start;
    return ctx.withEnd(limit, () => parseRegion(ctx));
}

/** Parses template nodes to the end of the region. */
function parseRegion(ctx: ParserContext): TemplateNode[] {
    return parseFrames(ctx, undefined).body;
}

/**
 * Reads again the tag at the cursor, as `parseRegion()` would read it with the tags `open` (lower
 * case, outermost first) open around it, and stops after it. For incremental.ts. Undefined when
 * that isn't the same as in the file: the tag isn't at the cursor, something in it closes one of
 * the `open` tags, or the text ends before it is closed. `height` is the tag's height in tags.
 * @internal
 */
export function reparseTag(ctx: ParserContext, open: readonly string[]): { tag: Tag; height: number } | undefined {
    const result = parseFrames(ctx, open);
    const tag = result.body[0];
    if (result.aborted || result.body.length !== 1 || tag.kind !== "Tag") {
        return undefined;
    }
    return { tag, height: result.height };
}

/**
 * The template parser. With `seed`, the tags named there are open below the root (they only
 * answer which tags are open), and the parse reads the one tag at the cursor and stops after it.
 */
function parseFrames(
    ctx: ParserContext,
    seed: readonly string[] | undefined,
): { body: TemplateNode[]; aborted: boolean; height: number } {
    const { text } = ctx;
    const root: Frame = {
        tag: undefined,
        body: [],
        from: 0,
        height: 0,
        rule: "free",
        startTagEnd: ctx.pos,
        flags: ctx.flags,
        reported: false,
    };
    const stack: Frame[] = [root];
    const top = (): Frame => stack[stack.length - 1];
    /** The stack indexes of the open tags, by name, innermost last. */
    const open = new Map<string, number[]>();
    for (const name of seed ?? []) {
        let indexes = open.get(name);
        if (indexes === undefined) {
            indexes = [];
            open.set(name, indexes);
        }
        indexes.push(stack.length);
        stack.push({ ...root, tag: undefined, from: root.body.length });
    }
    // With a seed: the stack height outside the tag being read, whether it was started, and
    // whether reading it alone failed.
    const base = stack.length;
    let started = false;
    let aborted = false;

    /** Takes the pending text, from the cursor to `i`, as one Text node. */
    const flushText = (i: number): void => {
        if (i > ctx.pos) {
            const start = ctx.pos;
            ctx.take("text", i - start);
            const node: Text = { kind: "Text", start, end: ctx.pos };
            top().body.push(node);
        }
    };

    /**
     * Closes the innermost open tag: with its end tag, implicitly (a free body, which becomes its
     * siblings), or as unclosed, calling `report`.
     */
    const closeTop = (endTag: EndTag | undefined, report?: (tag: Tag) => void): void => {
        const frame = stack.pop()!;
        const tag = frame.tag!;
        open.get(tag.name)!.pop();
        ctx.flags = frame.flags;
        const parent = top();
        if (!endTag && frame.rule === "free") {
            tag.implicitEnd = true;
            tag.end = frame.startTagEnd;
            parent.height = Math.max(parent.height, frame.height);
            return;
        }
        const bodyEnd = endTag ? endTag.start : ctx.pos;
        tag.body = frame.body.splice(frame.from);
        if (endTag) {
            tag.endTag = endTag;
            tag.end = endTag.end;
            if (frame.entry) {
                ctx.regionExit(tag, frame.entry);
            }
        } else {
            if (!frame.reported) {
                report?.(tag);
            }
            tag.end = Math.max(frame.startTagEnd, ctx.pos);
        }
        let height = frame.height + 1;
        if (height > MAX_DEPTH) {
            // The stack is explicit, so any depth parses; the tree, which others walk
            // recursively, keeps at most MAX_DEPTH nested tags: this body becomes one error node.
            ctx.reportTooDeep(tag.start, tag.nameEnd);
            const skipped: ErrorNode = { kind: "ErrorNode", start: frame.startTagEnd, end: bodyEnd };
            tag.body = bodyEnd > frame.startTagEnd ? [skipped] : [];
            height = 1;
        }
        parent.height = Math.max(parent.height, height);
    };

    const parseStartTag = (tagName: TagName): void => {
        const start = ctx.pos;
        const entry = ctx.regionEntry();
        ctx.take("tagOpen", 1);
        ctx.take("tagName", tagName.nameEnd - tagName.nameStart);
        const tag: Tag = {
            kind: "Tag",
            start,
            end: start,
            name: tagName.name,
            nameStart: tagName.nameStart,
            nameEnd: tagName.nameEnd,
            attributes: [],
            selfClosing: false,
            implicitEnd: false,
        };
        top().body.push(tag);
        top().height = Math.max(top().height, 1);
        let info = tagInfo(ctx, tagName);
        if (info.expression) {
            parseExpressionAttribute(ctx, tag);
        } else if (tag.name === "cfwhile") {
            parseWhileAttributes(ctx, tag);
        } else {
            const mark = ctx.mark();
            parseAttributes(ctx, tag);
            if (info.script && (ctx.errors.length > mark.errors || !atTagClose(ctx))) {
                // `<cfscript` without its `>`: the script starts right after the name (recovery).
                ctx.reset(mark);
                tag.attributes = [];
            }
        }
        const closed = closeStartTag(ctx, tag);
        tag.end = ctx.pos;
        if (tag.name === "cfimport") {
            addImport(ctx, tag);
        }
        // A cftransaction with `action` inside another has no body (01 §5.3).
        if (tag.name === "cftransaction" && attribute(tag, "action") && openIndex("cftransaction") > 0) {
            info = { ...info, body: "empty" };
        }
        if (info.body === "empty") {
            return;
        }
        if (tag.selfClosing) {
            if (info.script) {
                tag.script = [];
            } else {
                tag.body = [];
            }
            return;
        }
        if (info.script) {
            parseScriptBody(ctx, tag);
            tag.end = ctx.pos;
            if (tag.endTag) {
                ctx.regionExit(tag, entry);
            }
            return;
        }
        if (info.body === "tagdependent") {
            parseRawBody(ctx, tag);
            tag.end = ctx.pos;
            if (tag.endTag) {
                ctx.regionExit(tag, entry);
            }
            return;
        }
        const flags = ctx.flags;
        let hashes = info.hashes;
        if (OUTPUT_TAGS.has(tag.name)) {
            const output = constantValue(attribute(tag, "output")?.value)?.trim().toLowerCase();
            hashes = output === "true" || output === "yes";
        }
        if (hashes && !flags.hashes) {
            ctx.flags = { ...flags, hashes: true };
        }
        let indexes = open.get(tag.name);
        if (indexes === undefined) {
            indexes = [];
            open.set(tag.name, indexes);
        }
        indexes.push(stack.length);
        stack.push({
            tag,
            body: root.body,
            from: root.body.length,
            height: 0,
            rule: info.body === "must" ? "must" : "free",
            startTagEnd: ctx.pos,
            flags,
            reported: !closed,
            entry,
        });
    };

    /**
     * The end tag at the cursor closes the open tag at `index`, and every tag above it. Of the
     * must-body tags it leaves unclosed, only the innermost is reported (`mismatchedEndTag`), once:
     * the others usually follow from the same mistake, and are reported in turn once it is fixed.
     */
    const closeDownTo = (index: number, tagName: TagName): void => {
        let reported = false;
        while (stack.length - 1 > index) {
            closeTop(undefined, (tag) => {
                if (!reported) {
                    const message = `<${tag.name}> is not closed before </${tagName.name}>`;
                    ctx.forceError("mismatchedEndTag", message, tag.start, tag.nameEnd);
                    reported = true;
                }
            });
        }
        closeTop(parseEndTag(ctx, tagName));
    };

    /** The index in the stack of the innermost open tag called `name`, or -1. */
    const openIndex = (name: string): number => {
        const indexes = open.get(name);
        return indexes !== undefined && indexes.length > 0 ? indexes[indexes.length - 1] : -1;
    };

    if (seed !== undefined && markupAt(ctx, ctx.pos)?.type !== "start") {
        return { body: [], aborted: true, height: 0 };
    }
    // The cursor stays at the start of the pending text while `i` scans ahead.
    let i = ctx.pos;
    for (;;) {
        if (seed !== undefined && started && stack.length <= base) {
            // The tag was read.
            break;
        }
        if (i >= ctx.end) {
            flushText(i);
            aborted = seed !== undefined;
            break;
        }
        const c = text.charCodeAt(i);
        if (c === 60) {
            const markup = markupAt(ctx, i);
            if (markup?.type === "comment") {
                flushText(i);
                const start = ctx.pos;
                const scan = scanCfmlComment(text, start, ctx.end);
                ctx.take("cfmlComment", scan.end - start);
                if (!scan.closed) {
                    ctx.error("unclosed", "unclosed comment", start, start + 5);
                }
                const comment: Comment = { kind: "Comment", start, end: ctx.pos };
                top().body.push(comment);
                i = ctx.pos;
                continue;
            }
            if (markup?.type === "start") {
                flushText(i);
                started = true;
                parseStartTag(markup.tagName);
                i = ctx.pos;
                continue;
            }
            if (markup?.type === "end") {
                const index = openIndex(markup.tagName.name);
                if (seed !== undefined && index > 0 && index < base) {
                    // It closes a tag open around the one being read.
                    aborted = true;
                    break;
                }
                if (index > 0) {
                    flushText(i);
                    closeDownTo(index, markup.tagName);
                    i = ctx.pos;
                    continue;
                }
                // No open tag has this name: the end tag is text.
                let strayEnd = markup.tagName.nameEnd;
                while (strayEnd < ctx.end && isWhitespace(text.charCodeAt(strayEnd))) {
                    strayEnd++;
                }
                if (strayEnd < ctx.end && text.charCodeAt(strayEnd) === 62) {
                    strayEnd++;
                }
                ctx.error("strayEndTag", `</${markup.tagName.name}> has no start tag`, i, strayEnd);
                i = strayEnd;
                continue;
            }
        } else if (c === 35 && ctx.flags.hashes) {
            if (i + 1 < ctx.end && text.charCodeAt(i + 1) === 35) {
                i += 2;
                continue;
            }
            flushText(i);
            const start = ctx.pos;
            const expression = parseHashed(ctx, true);
            const output: Output = { kind: "Output", start, end: ctx.pos, expression };
            top().body.push(output);
            i = ctx.pos;
            continue;
        }
        i++;
    }
    if (seed !== undefined) {
        return { body: root.body, aborted, height: stack[base - 1].height };
    }
    // At the end, likewise, only the innermost must-body tag without an end tag is reported.
    let reported = false;
    while (stack.length > 1) {
        closeTop(undefined, (tag) => {
            if (!reported) {
                ctx.error("unclosed", `<${tag.name}> has no end tag`, tag.start, tag.nameEnd);
                reported = true;
            }
        });
    }
    return { body: root.body, aborted: false, height: root.height };
}
