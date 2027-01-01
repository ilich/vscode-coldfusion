// The CFML parser: an error-tolerant, lossless parser for the editor. It never throws.

import type { SourceFile, Statement, TemplateNode } from "./ast";
import { ParserContext } from "./context";
import type { SyntaxError } from "./errors";
import { rememberParse, reparseIncrementally } from "./incremental";
import { LineIndex } from "./lineIndex";
import { parseScript } from "./statements";
import type { TagSyntaxTable } from "./tagData";
import { parseTemplate } from "./template";
import type { Token } from "./tokens";

export * from "./ast";
export * from "./context";
export * from "./errors";
export * from "./expressions";
export { setReparseHookForTesting, setSpliceFaultForTesting, type ReparseInfo } from "./incremental";
export * from "./lineIndex";
export * from "./statements";
export * from "./tagData";
export * from "./template";
export * from "./tokens";
export * from "./walk";

/**
 * How to read a file: a tag template, a script component (a `.cfc` in script) or a script file
 * (`.cfs`).
 */
export type SourceKind = "template" | "component" | "script";

export interface ParseOptions {
    /** The tags the parser knows, from `tagTableFromDocs()`. */
    tags: TagSyntaxTable;
    /** Lucee's `handleUnquotedAttrValueAsString`: an unquoted attribute value is a string. Default true. */
    unquotedAttributeAsString?: boolean;
}

export interface ParseResult {
    text: string;
    kind: SourceKind;
    root: SourceFile;
    /** Every character of `text`, in order, without gaps. */
    tokens: Token[];
    /** The errors to show, sorted by position, at most one starting on each line (`firstErrorPerLine`). */
    errors: SyntaxError[];
    lineIndex: LineIndex;
    /**
     * Set when the parser fell back to a cheaper reading somewhere to stay linear on garbage (for
     * example, strings closed only on their own line). Valid code that follows may then parse
     * differently from the same code parsed alone, so an incremental reparse must fall back to a
     * full parse when the previous or the new result has it.
     */
    degraded?: true;
    /**
     * Set when the parser threw, which is a bug: the result is then one `ErrorNode` over the
     * whole text, with one `error` token and one error, so callers still get a lossless result.
     * The message of what was thrown.
     */
    crashed?: string;
    /**
     * Set when `reparse()` consumed this result: the new result shares its tree, tokens and
     * errors, and their offsets are now those of the new text, so `root`, `tokens`, `errors` and
     * `lineIndex` no longer fit `text`. Use the new result. Only a reparse that reuses the tree
     * sets it; one that falls back to a full parse leaves this result as it was and unmarked,
     * since it changed nothing in it.
     */
    superseded?: true;
}

let testHook: ((ctx: ParserContext) => void) | undefined;

/**
 * Runs `hook` at the start of every parse, inside its safety net; `undefined` removes it. For the
 * tests of the fallback only (a hook that throws).
 * @internal
 */
export function setParseHookForTesting(hook: ((ctx: ParserContext) => void) | undefined): void {
    testHook = hook;
}

/**
 * Parses `text`. Never throws; the tokens always cover the whole text. Should a sub-parser throw
 * anyway (a bug), the result is a fallback with `crashed` set.
 */
export function parse(text: string, kind: SourceKind, options: ParseOptions): ParseResult {
    try {
        return parseOrThrow(text, kind, options);
    } catch (error) {
        const body = text.length > 0 ? [{ kind: "ErrorNode" as const, start: 0, end: text.length }] : [];
        const root: SourceFile =
            kind === "template"
                ? { kind: "TemplateFile", start: 0, end: text.length, body }
                : { kind: "ScriptFile", start: 0, end: text.length, body };
        return {
            text,
            kind,
            root,
            tokens: text.length > 0 ? [{ kind: "error", start: 0, end: text.length }] : [],
            errors: [
                { code: "unexpected", message: "the parser failed on this file", start: 0, end: firstLineEnd(text) },
            ],
            lineIndex: new LineIndex(text),
            degraded: true,
            crashed: error instanceof Error ? error.message : String(error),
        };
    }
}

/** The end of the first line of `text` (before its line break). */
function firstLineEnd(text: string): number {
    const lf = text.indexOf("\n");
    const cr = text.indexOf("\r");
    const end = lf < 0 ? cr : cr < 0 ? lf : Math.min(lf, cr);
    return end < 0 ? text.length : end;
}

function parseOrThrow(text: string, kind: SourceKind, options: ParseOptions): ParseResult {
    const ctx = new ParserContext(text, {
        tags: options.tags,
        unquotedAttributeAsString: options.unquotedAttributeAsString ?? true,
    });
    testHook?.(ctx);
    let root: SourceFile;
    if (kind === "template") {
        // A BOM is trivia, as in script (Lucee drops it when it reads the file).
        if (text.charCodeAt(0) === 0xfeff) {
            ctx.take("whitespace", 1);
        }
        const body: TemplateNode[] = parseTemplate(ctx, () => false);
        const rest = skipRest(ctx);
        if (rest) {
            body.push(rest);
        }
        root = { kind: "TemplateFile", start: 0, end: text.length, body };
    } else {
        if (kind === "component") {
            ctx.flags = { ...ctx.flags, componentFile: true };
        }
        const body: Statement[] = parseScript(ctx, "end");
        const rest = skipRest(ctx);
        if (rest) {
            body.push(rest);
        }
        root = { kind: "ScriptFile", start: 0, end: text.length, body };
    }
    const lineIndex = new LineIndex(text);
    const result: ParseResult = {
        text,
        kind,
        root,
        tokens: ctx.tokens,
        errors: firstErrorPerLine(ctx.errors, lineIndex),
        lineIndex,
    };
    if (ctx.degraded) {
        result.degraded = true;
    }
    rememberParse(result, ctx);
    return result;
}

/**
 * The errors to show, sorted by position (start, then end, then code; a stable sort, so the result
 * doesn't depend on the order the parser reported them in). Of the errors that start on one line
 * only the first is kept, as the second error on a line is almost always a consequence of the
 * first. Position alone decides: an `unclosed` at a construct's start wins its line when it is
 * the earliest there, like any other error, and no code has priority. A `tooDeep` is always kept
 * and doesn't take its line from another error (a parse reports at most one). A pass over the
 * finished list, after parsing, so no parse decision depends on it; an incremental reparse
 * applies it again to the merged list and gets the same result.
 */
export function firstErrorPerLine(errors: readonly SyntaxError[], lineIndex: LineIndex): SyntaxError[] {
    const sorted = [...errors].sort(
        (a, b) => a.start - b.start || a.end - b.end || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
    );
    const kept: SyntaxError[] = [];
    let lastLine = -1;
    for (const error of sorted) {
        if (error.code === "tooDeep") {
            kept.push(error);
            continue;
        }
        const line = lineIndex.positionAt(error.start).line;
        if (line !== lastLine) {
            kept.push(error);
            lastLine = line;
        }
    }
    return kept;
}

/** A safety net: whatever a sub-parser left becomes one error node, so no text is lost. */
function skipRest(ctx: ParserContext) {
    return ctx.recover(() => false);
}

/** A change to a text: replace `[start, end)` of the old text with `text`. */
export interface TextChange {
    start: number;
    end: number;
    text: string;
}

/**
 * Applies `changes` and parses the new text. Only the smallest block or tag around the changes is
 * parsed again when that gives exactly the result of a full parse (incremental.ts); otherwise the
 * whole text is.
 *
 * **Changes.** Every range is in the previous text (`previous.text`), and the ranges don't
 * overlap; they may come in any order. They are applied from the end of the text backwards, so
 * none moves another. Insertions at the same offset keep their order (`[A, B]` gives `AB`), and
 * go before a deletion or replacement that starts there. LSP's `contentChanges` are sequential
 * (each in the text after the ones before it): convert them to ranges of the previous text
 * first, or pass them one call at a time.
 *
 * **Ownership.** A result has one owner, and `reparse()` consumes `previous`: the new result
 * shares its tree, tokens and errors, whose offsets after the changes are updated in place, so
 * the nodes outside the re-parsed region keep their identity. `previous.superseded` is then set,
 * and only `previous.text` and `previous.kind` are still right; a second `reparse()` of it is a
 * full parse of that text. (When the reparse falls back to a full parse, `previous` is left as
 * it was and not marked.) So no feature may hold a result across an `await` while a reparse of
 * it can run: take what it needs first, check `superseded`, or use the newest result.
 *
 * **Options.** `options` (the tag table, `unquotedAttributeAsString`) must be those of the parse
 * that gave `previous`: the reused parts of the tree were read with them. To change them, call
 * `parse()`.
 *
 * **Limits.** Any `tooDeep` error turns incremental parsing off for the whole file (each reparse
 * is then a full parse). The kind stays `previous.kind`: the caller must check `sourceKindFor()`
 * again after an edit (a `.cfc` changes kind when `<cf` appears or goes) and then call `parse()`.
 */
export function reparse(previous: ParseResult, changes: readonly TextChange[], options: ParseOptions): ParseResult {
    return reparseIncrementally(previous, changes, options, {
        full: (text) => parse(text, previous.kind, options),
        filter: firstErrorPerLine,
    });
}

/**
 * How Lucee reads a file (docs/parser/lucee-behaviour/01-tags.md §4.16): `.cfs` is script; a
 * `.cfc` is a script component when it has no `<cf` or `</cf` anywhere, or when it starts with
 * one; anything else is a template.
 *
 * Lucee also re-parses a `.cfc` as script when the tag parse finds no component; that needs a
 * parse, so it isn't done here.
 */
export function sourceKindFor(fileName: string, text: string): SourceKind {
    const name = fileName.toLowerCase();
    if (name.endsWith(".cfs")) {
        return "script";
    }
    if (!name.endsWith(".cfc")) {
        return "template";
    }
    const lower = text.toLowerCase();
    if (!lower.includes("<cf") && !lower.includes("</cf")) {
        return "component";
    }
    return startsWithScriptComponent(lower) ? "component" : "template";
}

function isWhitespace(c: string): boolean {
    return c === " " || c === "\t" || c === "\r" || c === "\n";
}

/** `text` is lower case. */
function startsWithScriptComponent(text: string): boolean {
    let i = 0;
    for (;;) {
        const c = text[i];
        if (c !== undefined && (isWhitespace(c) || c === "\uFEFF")) {
            i++;
        } else if (text.startsWith("/*", i)) {
            const close = text.indexOf("*/", i + 2);
            if (close < 0) {
                return false;
            }
            i = close + 2;
        } else if (text.startsWith("//", i)) {
            const lf = text.indexOf("\n", i);
            const cr = text.indexOf("\r", i);
            const end = lf < 0 ? cr : cr < 0 ? lf : Math.min(lf, cr);
            if (end < 0) {
                return false;
            }
            i = end;
        } else {
            break;
        }
    }
    const isWord = (word: string, at: number): boolean => {
        if (!text.startsWith(word, at)) {
            return false;
        }
        const after = text[at + word.length];
        return after === undefined || isWhitespace(after) || after === "{";
    };
    for (const modifier of ["abstract", "final"]) {
        if (text.startsWith(modifier, i) && isWhitespace(text[i + modifier.length] ?? "")) {
            let j = i + modifier.length;
            while (j < text.length && isWhitespace(text[j])) {
                j++;
            }
            return isWord("component", j);
        }
    }
    if (text.startsWith("import", i) && isWhitespace(text[i + 6] ?? "")) {
        return true;
    }
    return isWord("component", i) || isWord("interface", i);
}
