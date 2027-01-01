// The cursor the sub-parsers share: it reads the text, records tokens and errors, and tracks
// nesting and context flags.

import type { ErrorNode, Missing } from "./ast";
import type { ErrorCode, SyntaxError } from "./errors";
import type { ParseOptions } from "./index";
import type { TagSyntaxTable } from "./tagData";
import { isTrivia, type Token, type TokenKind } from "./tokens";

let parseHook: ((ctx: ParserContext) => void) | undefined;

/**
 * Runs `hook` at the start of every `parse()`, inside its safety net; `undefined` removes it. For
 * the tests of the fallback only (a hook that throws).
 * @internal
 */
export function setParseHookForTesting(hook: ((ctx: ParserContext) => void) | undefined): void {
    parseHook = hook;
}

/** Runs the hook of `setParseHookForTesting()`, if any. For `parse()`. @internal */
export function runParseHookForTesting(ctx: ParserContext): void {
    parseHook?.(ctx);
}

/** How deep `nest()` goes before it gives up (Review focus: 10,000 nested brackets or tags). */
export const MAX_DEPTH = 500;

/** A saved cursor state, for backtracking with `reset()`. Only `mark()` makes them. */
export interface Mark {
    readonly pos: number;
    readonly tokens: number;
    readonly errors: number;
}

interface SavedMark extends Mark {
    readonly missingAt: number;
    readonly suppressed: boolean;
    readonly tooDeepReported: boolean;
}

/**
 * What a region re-parse (incremental.ts) needs to read a block or tag again as the full parse
 * read it: the state the parse was in when it reached the region. Kept in `regionStates`, by
 * node, for the blocks (`{ … }` read by the block parser) and the tags closed by their end tag.
 * Holds no offsets, so it stays true when the region's offsets shift.
 * @internal
 */
export interface RegionState {
    readonly flags: ContextFlags;
    /** The `nest()` depth. */
    readonly depth: number;
    /** The statement context of a block (statements.ts `Where`). */
    readonly where?: string;
    /** How many tag prefixes `cfimport` had added when the region started. */
    readonly prefixes: number;
    /** The region added a tag prefix. */
    readonly addsPrefixes: boolean;
    /** The region was read with its end narrowed (inside a tag island). */
    readonly narrowed: boolean;
    /**
     * The flags were different when the region ended: a component declaration sets `inComponent`
     * for the rest of the parse, in place (statements.ts), so what follows is read differently.
     */
    readonly changesFlags: boolean;
    /** How many errors (before `firstErrorPerLine()`) its parse reported. Updated by incremental.ts. */
    errors: number;
    /**
     * The prescan budget its parse spent (`ParserContext.prescanBudget`); after a reparse of a
     * region inside it, a lower bound. Updated by incremental.ts.
     */
    spent: number;
}

/**
 * The `RegionState` of each block and tag a parse read, by node. A side table, so the tree and
 * the public types stay as they are.
 * @internal
 */
export const regionStates = new WeakMap<object, RegionState>();

/** The state at the start of a region, from `ParserContext.regionEntry()`. @internal */
export interface RegionEntry {
    readonly flags: ContextFlags;
    readonly depth: number;
    readonly prefixes: number;
    readonly errors: number;
    readonly budget: number;
    readonly narrowed: boolean;
}

/** Where the parser is, as far as the language is concerned. */
export interface ContextFlags {
    /** `#…#` is live in template text (docs/parser/lucee-behaviour/01-tags.md §4.11). */
    hashes: boolean;
    inComponent: boolean;
    inFunction: boolean;
    inTagAttribute: boolean;
    inHash: boolean;
    /** Script inside `<cfscript>`: every statement list stops at `</cfscript>`. */
    inCfscript?: boolean;
    /** A script component file (`.cfc`), whose top level holds a component or interface. */
    componentFile?: boolean;
}

/** `$`, `_`, ASCII letters, `€` and `£` (03-expressions §2.3). */
export function isIdentifierStart(c: number): boolean {
    return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36 || c === 0x20ac || c === 0xa3;
}

/** An identifier start or an ASCII digit. */
export function isIdentifierPart(c: number): boolean {
    return isIdentifierStart(c) || (c >= 48 && c <= 57);
}

/** Space or tab. Line breaks are separate; Lucee's whitespace is exactly these four. */
function isSpace(c: number): boolean {
    return c === 32 || c === 9;
}

function isLineBreak(c: number): boolean {
    return c === 10 || c === 13;
}

function isHighSurrogate(c: number): boolean {
    return c >= 0xd800 && c <= 0xdbff;
}

function isLowSurrogate(c: number): boolean {
    return c >= 0xdc00 && c <= 0xdfff;
}

function lower(c: number): number {
    return c >= 65 && c <= 90 ? c + 32 : c;
}

/**
 * Finds the end of a CFML comment `<!--- … --->` starting at `start`. They nest. Returns the
 * offset after the closing `--->`, or `end` and `closed: false` when it isn't closed.
 */
export function scanCfmlComment(text: string, start: number, end: number): { end: number; closed: boolean } {
    let depth = 0;
    let i = start;
    while (i < end) {
        if (text.startsWith("<!---", i)) {
            depth++;
            i += 5;
        } else if (text.startsWith("--->", i)) {
            depth--;
            i += 4;
            if (depth === 0) {
                return { end: Math.min(i, end), closed: i <= end };
            }
        } else {
            i++;
        }
    }
    return { end, closed: false };
}

/**
 * The only way sub-parsers consume text. Every character of `[start, end)` must go through
 * `take()`, `skipTrivia()` or `recover()`, so the tokens are contiguous and lossless.
 *
 * **One error per recovery.** After an error is reported, `error()` (and `missing()`, and
 * `recover()`'s own report) drops further errors until the parser consumes a significant token:
 * a `take()` of a non-trivia kind, or text skipped by `recover()`. So a single typo, and the
 * missing pieces and skipped text that follow from it, give one error. Trivia (whitespace and
 * comments) doesn't count as progress. `reset()` restores this state with the rest.
 */
export class ParserContext {
    readonly text: string;
    /** Where the region starts. */
    readonly start: number;
    /**
     * Where the region ends; nothing at or after it is read as the current character. `withEnd()`
     * narrows it for a while.
     */
    get end(): number {
        return this.regionEnd;
    }
    readonly tags: TagSyntaxTable;
    readonly options: Required<ParseOptions>;
    readonly tokens: Token[] = [];
    readonly errors: SyntaxError[] = [];
    /** The cursor. Move it only with the consuming methods and `reset()`, or tokens get gaps. */
    pos: number;
    flags: ContextFlags = {
        hashes: false,
        inComponent: false,
        inFunction: false,
        inTagAttribute: false,
        inHash: false,
    };

    /**
     * The tag prefixes `cfimport` added so far in this parse, lower case, in the order they were
     * added (docs/parser/lucee-behaviour/01-tags.md §4.14). An empty prefix is allowed.
     */
    readonly tagPrefixes: string[] = [];

    private regionEnd: number;

    /** Where the region ends as constructed, before any `withEnd()`: for sizes that cover the whole parse. */
    readonly fullEnd: number;

    /**
     * True once a sub-parser fell back to a cheaper, less exact reading to stay linear on
     * garbage (the expression prescans' budget, 03-expressions). The result then depends on text
     * far from where it differs, so an incremental reparse must not reuse any of this parse.
     * Never reset, not even by `reset()`.
     */
    degraded = false;

    /**
     * The characters the expression prescans may still read (expressions.ts): sized on the whole
     * region, linear in it, and shared by every narrowed region of the parse.
     * @internal
     */
    prescanBudget: number;

    /**
     * The string and parenthesis prescans this parse ran (expressions.ts), as pairs of offsets:
     * where each started and how far it read (the region end when it found no closer). An
     * incremental reparse keeps text before a region only when no prescan read into it from
     * before.
     * @internal
     */
    readonly scans: number[] = [];

    /**
     * The last `commentClose()` search: the first block comment closer that starts at or after
     * `from` starts at `at` (-1 for none).
     */
    private closeSearch = { from: -1, at: -1 };

    private suppressed = false;
    private tooDeepReported = false;
    private missingAt = -1;
    private depth = 0;

    constructor(text: string, options: Required<ParseOptions>, start = 0, end = text.length) {
        this.text = text;
        this.options = options;
        this.tags = options.tags;
        this.start = Math.max(0, Math.min(start, text.length));
        this.regionEnd = Math.max(this.start, Math.min(end, text.length));
        this.fullEnd = this.regionEnd;
        this.pos = this.start;
        this.prescanBudget = 8 * (this.fullEnd - this.start) + 10000;
    }

    /**
     * True when an error was reported and no significant token has been read since: what comes
     * next is probably part of the same mistake (see the class comment).
     */
    get errorPending(): boolean {
        return this.suppressed;
    }

    /** True at the end of the region. */
    get eof(): boolean {
        return this.pos >= this.end;
    }

    /** The character (UTF-16 code unit) `offset` after the cursor, or "" outside the region. */
    peek(offset = 0): string {
        const i = this.pos + offset;
        return i >= this.start && i < this.end ? this.text[i] : "";
    }

    /** True when `s` is next, ignoring ASCII case. */
    at(s: string): boolean {
        if (this.pos + s.length > this.end) {
            return false;
        }
        for (let i = 0; i < s.length; i++) {
            const a = this.text.charCodeAt(this.pos + i);
            const b = s.charCodeAt(i);
            if (a !== b && lower(a) !== lower(b)) {
                return false;
            }
        }
        return true;
    }

    /** True when `word` is next, ignoring ASCII case, and no identifier character follows it. */
    atWord(word: string): boolean {
        if (!this.at(word)) {
            return false;
        }
        const after = this.pos + word.length;
        return after >= this.end || !isIdentifierPart(this.text.charCodeAt(after));
    }

    /** The length of the identifier at the cursor (03-expressions §2.3), 0 if there is none. */
    identifierLength(): number {
        if (this.pos >= this.end || !isIdentifierStart(this.text.charCodeAt(this.pos))) {
            return 0;
        }
        let i = this.pos + 1;
        while (i < this.end && isIdentifierPart(this.text.charCodeAt(i))) {
            i++;
        }
        return i - this.pos;
    }

    /**
     * Consumes `length` characters (clamped to the region) as one token and returns it. A token
     * never ends between the two halves of a surrogate pair: it takes the low half too. A
     * zero-length token is returned but not recorded.
     */
    take(kind: TokenKind, length: number): Token {
        let end = Math.min(this.pos + Math.max(0, length), this.end);
        if (
            end > this.pos &&
            end < this.end &&
            isHighSurrogate(this.text.charCodeAt(end - 1)) &&
            isLowSurrogate(this.text.charCodeAt(end))
        ) {
            end++;
        }
        const token: Token = { kind, start: this.pos, end };
        if (end > this.pos) {
            this.tokens.push(token);
            if (!isTrivia(kind)) {
                this.suppressed = false;
            }
        }
        this.pos = end;
        return token;
    }

    /**
     * Consumes whitespace, line breaks and comments as trivia tokens. Both modes skip spaces,
     * tabs, line breaks (one `newline` token per run) and nested CFML comments `<!--- --->`.
     * "script" mode also skips `//` line comments, block comments (slash-star) and doc comments
     * (slash-star-star; the empty comment of four characters is a doc comment, as in Lucee), and a
     * BOM.
     *
     * `newline` is true when a line break comes right before the next token, looking back over
     * spaces only (02-script-statements §2.4): a `//` comment ends at its line break, so it
     * counts, but a block comment after the line break hides it. An unclosed comment runs to the
     * end of the region with an `unclosed` error.
     */
    skipTrivia(mode: "script" | "tag"): { newline: boolean } {
        const script = mode === "script";
        let newline = false;
        while (this.pos < this.end) {
            const c = this.text.charCodeAt(this.pos);
            if (isSpace(c) || (script && c === 0xfeff)) {
                let i = this.pos + 1;
                for (; i < this.end; i++) {
                    const next = this.text.charCodeAt(i);
                    if (!isSpace(next) && !(script && next === 0xfeff)) {
                        break;
                    }
                }
                this.take("whitespace", i - this.pos);
            } else if (isLineBreak(c)) {
                let i = this.pos + 1;
                while (i < this.end && isLineBreak(this.text.charCodeAt(i))) {
                    i++;
                }
                this.take("newline", i - this.pos);
                newline = true;
            } else if (script && c === 47 && this.peek(1) === "/") {
                let i = this.pos + 2;
                while (i < this.end && !isLineBreak(this.text.charCodeAt(i))) {
                    i++;
                }
                this.take("lineComment", i - this.pos);
            } else if (script && c === 47 && this.peek(1) === "*") {
                const start = this.pos;
                const close = this.commentClose(start + 2);
                const kind = this.peek(2) === "*" ? "docComment" : "blockComment";
                if (close < 0 || close + 2 > this.end) {
                    this.take(kind, this.end - start);
                    // Reported even when an error is pending: it hides the rest of the region.
                    this.push("unclosed", "unclosed comment", start, start + 2);
                } else {
                    this.take(kind, close + 2 - start);
                }
                newline = false;
            } else if (c === 60 && this.at("<!---")) {
                const start = this.pos;
                const scan = scanCfmlComment(this.text, start, this.end);
                this.take("cfmlComment", scan.end - start);
                if (!scan.closed) {
                    this.push("unclosed", "unclosed comment", start, start + 5);
                }
                newline = false;
            } else {
                break;
            }
        }
        return { newline };
    }

    /** The state at the start of a region (a block or tag), for `regionExit()`. @internal */
    regionEntry(): RegionEntry {
        return {
            // A copy: the flags object may be changed in place later.
            flags: { ...this.flags },
            depth: this.depth,
            prefixes: this.tagPrefixes.length,
            errors: this.errors.length,
            budget: this.prescanBudget,
            narrowed: this.regionEnd < this.text.length,
        };
    }

    /** Records the `RegionState` of `node`, whose parse started at `entry`. @internal */
    regionExit(node: object, entry: RegionEntry, where?: string): void {
        const state: RegionState = {
            flags: entry.flags,
            depth: entry.depth,
            prefixes: entry.prefixes,
            addsPrefixes: this.tagPrefixes.length > entry.prefixes,
            narrowed: entry.narrowed,
            changesFlags: !sameFlags(entry.flags, this.flags),
            errors: this.errors.length - entry.errors,
            spent: entry.budget - this.prescanBudget,
        };
        if (where !== undefined) {
            (state as { where?: string }).where = where;
        }
        regionStates.set(node, state);
    }

    /**
     * Puts a fresh context where a region starts, in the state `regionExit()` recorded for it:
     * the cursor at `pos`, the flags, the nesting depth and the tag prefixes. For incremental.ts.
     * @internal
     */
    startRegion(pos: number, state: RegionState, prefixes: readonly string[]): void {
        this.pos = pos;
        this.flags = { ...state.flags };
        this.depth = state.depth;
        this.tagPrefixes.push(...prefixes.slice(0, state.prefixes));
    }

    /** Saves the cursor state. */
    mark(): Mark {
        const mark: SavedMark = {
            pos: this.pos,
            tokens: this.tokens.length,
            errors: this.errors.length,
            missingAt: this.missingAt,
            suppressed: this.suppressed,
            tooDeepReported: this.tooDeepReported,
        };
        return mark;
    }

    /**
     * Goes back to a mark from `mark()`: restores the cursor and drops later tokens and errors.
     * Flags are not restored: change them only with `withFlags()`, which restores them itself.
     */
    reset(mark: Mark): void {
        const saved = mark as SavedMark;
        this.pos = saved.pos;
        this.tokens.length = Math.min(this.tokens.length, saved.tokens);
        this.errors.length = Math.min(this.errors.length, saved.errors);
        this.missingAt = saved.missingAt;
        this.suppressed = saved.suppressed;
        this.tooDeepReported = saved.tooDeepReported;
    }

    /**
     * Reports an error over `[start, end)`, clamped to the text, unless an error was reported and
     * no significant token has been consumed since (see the class comment).
     */
    error(code: ErrorCode, message: string, start: number, end: number): void {
        if (this.suppressed) {
            return;
        }
        this.push(code, message, start, end);
    }

    /**
     * Reports an error even when one is pending. For the rare construct that must report several
     * problems at once (each tag a mismatched end tag leaves unclosed). Errors are suppressed
     * afterwards, as after `error()`.
     */
    forceError(code: ErrorCode, message: string, start: number, end: number): void {
        this.push(code, message, start, end);
    }

    /**
     * Reports `tooDeep` as an overflowing `nest()` does: only the first time in a parse. For
     * parsers that keep their own stack instead of recursing (the template parser's open tags).
     */
    reportTooDeep(start: number, end: number): void {
        if (!this.tooDeepReported) {
            this.tooDeepReported = true;
            this.push("tooDeep", "nesting is too deep", start, end);
        }
    }

    /**
     * Where the last construct read so far ends: the end of the last significant (non-trivia)
     * token, or a `Missing` node made after it, which sits after the trivia before the cursor.
     * A node that ends where its content ends takes this, so its last child stays inside it.
     */
    significantEnd(): number {
        let end = this.start;
        for (let i = this.tokens.length - 1; i >= 0; i--) {
            if (!isTrivia(this.tokens[i].kind)) {
                end = this.tokens[i].end;
                break;
            }
        }
        return this.missingAt > end && this.missingAt <= this.pos ? this.missingAt : end;
    }

    /** A zero-width `Missing` node at the cursor, with an "expected <x>" error. */
    missing(expected: string): Missing {
        this.missingAt = this.pos;
        this.error("expected", `expected ${expected}`, this.pos, this.pos);
        return { kind: "Missing", start: this.pos, end: this.pos, expected };
    }

    /**
     * Skips text until `stop(this)` is true or the region ends, and returns it as an `ErrorNode`
     * (one `error` token). Words (runs of identifier characters) are skipped whole and surrogate
     * pairs are never split, so `stop` never sees the middle of either. Reports an `unexpected`
     * error for the skipped text unless an error is already pending; either way, errors are
     * reported again afterwards.
     *
     * **Progress.** Without options, when `stop` is already true at the cursor nothing is
     * consumed and the result is `undefined`. A loop that calls `recover()` on a token it can't
     * handle (a stray `}` when `stop` looks for `}`) must pass `{ atLeastOne: true }`, which
     * skips at least one word or character before consulting `stop`; otherwise it never ends.
     * At the end of the region there is nothing to skip and the result is `undefined` either way.
     */
    recover(stop: (ctx: ParserContext) => boolean, options?: { atLeastOne?: boolean }): ErrorNode | undefined {
        const start = this.pos;
        let force = options?.atLeastOne === true;
        while (this.pos < this.end && (force || !stop(this))) {
            force = false;
            const c = this.text.charCodeAt(this.pos);
            let i = this.pos + 1;
            if (isIdentifierPart(c)) {
                while (i < this.end && isIdentifierPart(this.text.charCodeAt(i))) {
                    i++;
                }
            } else if (isHighSurrogate(c) && i < this.end && isLowSurrogate(this.text.charCodeAt(i))) {
                i++;
            }
            this.pos = i;
        }
        const stopAt = this.pos;
        this.pos = start;
        if (stopAt === start) {
            return undefined;
        }
        this.error("unexpected", `unexpected ${describe(this.text.slice(start, stopAt))}`, start, stopAt);
        this.take("error", stopAt - start);
        return { kind: "ErrorNode", start, end: this.pos };
    }

    /**
     * Goes one level deeper, like `nest()` but without callbacks, for hot recursive paths where
     * every stack frame counts (the expression parser). Returns false at depth `MAX_DEPTH`, with
     * the same single `tooDeep` report as `nest()`; the caller should then skip the rest of the
     * construct and must not call `leave()`. After a true result, call `leave()` exactly once.
     */
    enter(): boolean {
        if (this.depth >= MAX_DEPTH) {
            if (!this.tooDeepReported) {
                this.tooDeepReported = true;
                this.push("tooDeep", "nesting is too deep", this.pos, Math.min(this.pos + 1, this.end));
            }
            return false;
        }
        this.depth++;
        return true;
    }

    /** Leaves the level entered with a successful `enter()`. */
    leave(): void {
        this.depth--;
    }

    /**
     * Runs `parse` one level deeper. At depth `MAX_DEPTH` it runs `tooDeep` instead, which should
     * skip the rest of the construct. The first overflow of a parse reports `tooDeep`, whatever
     * errors are pending; later ones report nothing.
     */
    nest<T>(parse: () => T, tooDeep: () => T): T {
        if (this.depth >= MAX_DEPTH) {
            if (!this.tooDeepReported) {
                this.tooDeepReported = true;
                this.push("tooDeep", "nesting is too deep", this.pos, Math.min(this.pos + 1, this.end));
            }
            return tooDeep();
        }
        this.depth++;
        try {
            return parse();
        } finally {
            this.depth--;
        }
    }

    /**
     * Runs `parse` with the region ending at `end` (never later than it ends now, never before the
     * cursor), and restores the end after. Everything `parse` calls stops there, as at the end of
     * the text: a template region that ends at the three backticks of a tag island, for example.
     */
    withEnd<T>(end: number, parse: () => T): T {
        const saved = this.regionEnd;
        this.regionEnd = Math.max(this.pos, Math.min(end, saved));
        try {
            return parse();
        } finally {
            this.regionEnd = saved;
        }
    }

    /** Runs `parse` with some flags changed, and restores them after. */
    withFlags<T>(flags: Partial<ContextFlags>, parse: () => T): T {
        const saved = this.flags;
        this.flags = { ...saved, ...flags };
        try {
            return parse();
        } finally {
            this.flags = saved;
        }
    }

    /**
     * Where the first block comment closer (star, slash) at or after `i` starts in the whole
     * text, or -1: the end of a block comment opened before `i`. Callers clamp it to the region. The last answer is kept, and a
     * question before it scans only up to where it started, so the many unclosed comments of a
     * garbage file, and the look-aheads and resets over them, don't each scan to the end.
     */
    commentClose(i: number): number {
        const last = this.closeSearch;
        if (last.from >= 0 && i >= last.from && (last.at < 0 || i <= last.at)) {
            return last.at;
        }
        let at: number;
        if (last.from >= 0 && i < last.from) {
            // A closer that starts before `last.from`, or else the one found from there.
            at = last.at;
            for (let j = i; j < last.from; j++) {
                if (this.text.charCodeAt(j) === 42 && this.text.charCodeAt(j + 1) === 47) {
                    at = j;
                    break;
                }
            }
        } else {
            at = this.text.indexOf("*/", i);
        }
        this.closeSearch = { from: i, at };
        return at;
    }

    private push(code: ErrorCode, message: string, start: number, end: number): void {
        const length = this.text.length;
        const s = Math.max(0, Math.min(start, length));
        const e = Math.max(s, Math.min(end, length));
        this.errors.push({ code, message, start: s, end: e });
        this.suppressed = true;
    }
}

/** True when `a` and `b` have the same flags set. @internal */
export function sameFlags(a: ContextFlags, b: ContextFlags): boolean {
    return (
        a.hashes === b.hashes &&
        a.inComponent === b.inComponent &&
        a.inFunction === b.inFunction &&
        a.inTagAttribute === b.inTagAttribute &&
        a.inHash === b.inHash &&
        a.inCfscript === b.inCfscript &&
        a.componentFile === b.componentFile
    );
}

/** A short quote of skipped text for an error message. */
function describe(text: string): string {
    const firstLine = text.split(/\r\n|\r|\n/, 1)[0].trim();
    const shown = firstLine.length > 30 ? `${firstLine.slice(0, 30)}…` : firstLine;
    return shown ? `"${shown}"` : "text";
}
