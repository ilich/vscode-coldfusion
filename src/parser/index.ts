// The CFML parser: an error-tolerant, lossless parser for the editor. It never throws.

import type { SourceFile, Statement, TemplateNode } from "./ast";
import { ParserContext } from "./context";
import type { SyntaxError } from "./errors";
import { LineIndex } from "./lineIndex";
import { parseScript } from "./statements";
import type { TagSyntaxTable } from "./tagData";
import { parseTemplate } from "./template";
import type { Token } from "./tokens";

export * from "./ast";
export * from "./context";
export * from "./errors";
export * from "./expressions";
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
    errors: SyntaxError[];
    lineIndex: LineIndex;
    /**
     * Set when the parser fell back to a cheaper reading somewhere to stay linear on garbage (for
     * example, strings closed only on their own line). Valid code that follows may then parse
     * differently from the same code parsed alone, so an incremental reparse must fall back to a
     * full parse when the previous or the new result has it.
     */
    degraded?: true;
}

/** Parses `text`. Never throws; the tokens always cover the whole text. */
export function parse(text: string, kind: SourceKind, options: ParseOptions): ParseResult {
    const ctx = new ParserContext(text, {
        tags: options.tags,
        unquotedAttributeAsString: options.unquotedAttributeAsString ?? true,
    });
    let root: SourceFile;
    if (kind === "template") {
        const body: TemplateNode[] = parseTemplate(ctx, () => false);
        const rest = skipRest(ctx);
        if (rest) {
            body.push(rest);
        }
        root = { kind: "TemplateFile", start: 0, end: text.length, body };
    } else {
        const body: Statement[] = parseScript(ctx, "end");
        const rest = skipRest(ctx);
        if (rest) {
            body.push(rest);
        }
        root = { kind: "ScriptFile", start: 0, end: text.length, body };
    }
    const result: ParseResult = {
        text,
        kind,
        root,
        tokens: ctx.tokens,
        errors: ctx.errors,
        lineIndex: new LineIndex(text),
    };
    if (ctx.degraded) {
        result.degraded = true;
    }
    return result;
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
 * Applies `changes` (non-overlapping ranges of the previous text, in any order) and parses the
 * new text. For now this is a full parse.
 */
export function reparse(previous: ParseResult, changes: readonly TextChange[], options: ParseOptions): ParseResult {
    const sorted = [...changes].sort((a, b) => b.start - a.start);
    let text = previous.text;
    for (const change of sorted) {
        const start = Math.max(0, Math.min(change.start, text.length));
        const end = Math.max(start, Math.min(change.end, text.length));
        text = text.slice(0, start) + change.text + text.slice(end);
    }
    return parse(text, previous.kind, options);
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
