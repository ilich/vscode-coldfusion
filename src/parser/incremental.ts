// Incremental re-parsing (design: "Incremental re-parsing"). After an edit, only the smallest
// reusable region around it is parsed again: a `{ … }` block, or a tag closed by its end tag (its
// body, or the script of a cfscript). The rule: the result is exactly what a full parse of the new
// text gives. So a region is reused only when the parse before it can't have read into it, it is
// read again in the state the full parse read it in, and it ends where it ended before; anything
// else parses the whole file.

import type { Node, SourceFile, Tag } from "./ast";
import { MAX_DEPTH, ParserContext, regionStates, sameFlags, type RegionState } from "./context";
import type { SyntaxError } from "./errors";
import type { ParseOptions, ParseResult, TextChange } from "./index";
import { LineIndex } from "./lineIndex";
import { reparseBlock } from "./statements";
import { reparseTag } from "./template";
import type { Token } from "./tokens";
import { children } from "./walk";

/** What a reparse needs from the parse before it, besides the `ParseResult`. */
interface ParseData {
    /** Every error the parse reported, before `firstErrorPerLine()`: the filter isn't local. */
    rawErrors: SyntaxError[];
    /** `ParserContext.scans`: where each prescan started and how far it read. */
    scans: number[];
    /** The tag prefixes `cfimport` added, in order. */
    prefixes: readonly string[];
    /**
     * The prescan budget left, in characters: exact after a full parse, a lower bound after a
     * reparse (`parseCandidate()`).
     */
    budgetLeft: number;
}

/** By result, so `ParseResult` keeps its public shape. */
const parseData = new WeakMap<ParseResult, ParseData>();

/** How many enclosing regions a reparse tries, innermost first, before it parses the whole file. */
const MAX_ATTEMPTS = 3;

/** What `setReparseHookForTesting()` reports about each reparse. */
export interface ReparseInfo {
    /** The characters parsed: the new region's length, or the whole text's after a full parse. */
    reparsedLength: number;
    /** The region parsed again, in the new text; undefined after a full parse. */
    region?: { kind: "block" | "tag"; start: number; end: number };
}

let reparseHook: ((info: ReparseInfo) => void) | undefined;

/**
 * Calls `hook` after every `reparse()` with what it parsed; `undefined` removes it. For the tests
 * that check a keystroke re-parses only a small region.
 * @internal
 */
export function setReparseHookForTesting(hook: ((info: ReparseInfo) => void) | undefined): void {
    reparseHook = hook;
}

/** Keeps what a later reparse of `result` needs from the context that parsed it. @internal */
export function rememberParse(result: ParseResult, ctx: ParserContext): void {
    parseData.set(result, {
        rawErrors: ctx.errors,
        scans: ctx.scans,
        prefixes: ctx.tagPrefixes,
        budgetLeft: ctx.prescanBudget,
    });
}

/** A region that may be parsed again: a block or tag around the edit, with what it needs. */
interface Candidate {
    node: Node;
    kind: "block" | "tag";
    parent: Node;
    state: RegionState;
    /** The tags open around a tag, outermost first (the template parser's stack). */
    open: string[];
    /** The tags around a tag in the tree: the ones in `open` whose body holds it. */
    depth: number;
}

/** What the caller passes in: the full parse and the error filter (index.ts). */
export interface Parsers {
    full: (text: string) => ParseResult;
    filter: (errors: readonly SyntaxError[], lineIndex: LineIndex) => SyntaxError[];
}

/**
 * Applies `changes` to `previous` and parses the result, re-parsing only the region the changes
 * touch when that gives the same result as a full parse. `previous` is used up: its tree, tokens
 * and errors are reused and their offsets updated in place (see `reparse()` in index.ts).
 * @internal
 */
export function reparseIncrementally(
    previous: ParseResult,
    changes: readonly TextChange[],
    options: ParseOptions,
    parsers: Parsers,
): ParseResult {
    const sorted = sortChanges(previous.text.length, changes);
    let text = previous.text;
    let from = text.length;
    let to = 0;
    let overlap = false;
    let lowest = text.length;
    for (const { start, end, text: inserted } of sorted) {
        if (end > lowest) {
            overlap = true;
        }
        lowest = start;
        from = Math.min(from, start);
        to = Math.max(to, end);
        text = text.slice(0, start) + inserted + text.slice(end);
    }
    let result: ParseResult | undefined;
    if (!overlap && sorted.length > 0) {
        try {
            result = reparseRegion(previous, text, from, to, options, parsers);
        } catch {
            // A bug in the bookkeeping: the full parse below is always right.
            result = undefined;
        }
    }
    if (result === undefined) {
        result = parsers.full(text);
        reparseHook?.({ reparsedLength: text.length });
    }
    return result;
}

/**
 * `changes`, clamped to a text of `length`, in the order to apply them one after another without
 * moving the offsets of those still to come: from the end of the text backwards (by start, then
 * by end, both descending). Insertions at one offset go in reverse input order, so that `[A, B]`
 * at one offset gives `AB`; a deletion or replacement starting there comes before them, so the
 * insertions go in front of it.
 */
function sortChanges(length: number, changes: readonly TextChange[]): TextChange[] {
    return changes
        .map((change, index) => {
            const start = Math.max(0, Math.min(change.start, length));
            const end = Math.max(start, Math.min(change.end, length));
            return { start, end, text: change.text, index };
        })
        .sort((x, y) => y.start - x.start || y.end - x.end || y.index - x.index);
}

let spliceFault: (() => void) | undefined;

/**
 * Calls `fault` in the middle of the next splices, after the tree was shifted; `undefined` removes
 * it. For the test that a splice that throws part-way leaves later reparses right.
 * @internal
 */
export function setSpliceFaultForTesting(fault: (() => void) | undefined): void {
    spliceFault = fault;
}

/**
 * The reparse of `[from, to)` of the old text, which became `text`, or undefined when no region
 * can be reused.
 */
function reparseRegion(
    previous: ParseResult,
    text: string,
    from: number,
    to: number,
    options: ParseOptions,
    parsers: Parsers,
): ParseResult | undefined {
    const data = parseData.get(previous);
    if (data === undefined || previous.degraded || previous.crashed !== undefined) {
        return undefined;
    }
    // A `tooDeep` stops later ones being reported, anywhere in the file.
    if (data.rawErrors.some((e) => e.code === "tooDeep")) {
        return undefined;
    }
    const delta = text.length - previous.text.length;
    const { candidates, path } = findCandidates(previous.root, from, to);
    let attempts = 0;
    for (let k = candidates.length - 1; k >= 0 && attempts < MAX_ATTEMPTS; k--) {
        const candidate = candidates[k];
        const bounds = reusableBounds(previous, data, candidate, text, from, to);
        if (bounds === undefined) {
            continue;
        }
        attempts++;
        const region = parseCandidate(data, candidate, text, delta, options);
        if (region === "full") {
            return undefined;
        }
        if (region === undefined) {
            continue;
        }
        const result = splice(previous, data, candidate, bounds, region, text, delta, path, parsers);
        reparseHook?.({
            reparsedLength: region.node.end - region.node.start,
            region: { kind: candidate.kind, start: region.node.start, end: region.node.end },
        });
        return result;
    }
    return undefined;
}

/** Node kinds a region can lie in: statements and tags, but no expression (they may retry a `{`). */
const CONTAINERS: ReadonlySet<string> = new Set([
    "TemplateFile",
    "ScriptFile",
    "Tag",
    "Block",
    "FunctionDeclaration",
    "ComponentDeclaration",
    "StaticBlock",
    "If",
    "While",
    "DoWhile",
    "For",
    "ForIn",
    "Switch",
    "SwitchCase",
    "Try",
    "Catch",
    "ScriptTag",
]);

/**
 * The regions around `[from, to)`, outermost first, and every node on the way down (the
 * ancestors whose recorded error counts change with the region's).
 */
function findCandidates(root: SourceFile, from: number, to: number): { candidates: Candidate[]; path: Node[] } {
    const candidates: Candidate[] = [];
    const path: Node[] = [root];
    const open: string[] = [];
    let depth = 0;
    let node = root as Node;
    for (;;) {
        const kids = children(node);
        let child: Node | undefined;
        for (const kid of kids) {
            if (kid.start <= from && to <= kid.end) {
                if (kid.start < from && to < kid.end) {
                    child = kid;
                    break;
                }
                child ??= kid;
            }
        }
        if (child === undefined) {
            break;
        }
        const body: readonly Node[] | undefined =
            node.kind === "TemplateFile" || node.kind === "Tag" ? node.body : undefined;
        if (body !== undefined && body.includes(child)) {
            // The template parser's stack here: the tag whose body this is, and the free-body
            // tags before it in the body that were closed only implicitly, later.
            if (node.kind === "Tag") {
                open.push(node.name);
                depth++;
            }
            for (const sibling of body) {
                if (sibling === child) {
                    break;
                }
                if (sibling.kind === "Tag" && (sibling as Tag).implicitEnd) {
                    open.push((sibling as Tag).name);
                }
            }
        }
        const state = regionStates.get(child);
        if (state !== undefined) {
            if (child.kind === "Block") {
                candidates.push({ node: child, kind: "block", parent: node, state, open: [], depth: 0 });
            } else if (child.kind === "Tag" && child.endTag !== undefined && body !== undefined) {
                candidates.push({ node: child, kind: "tag", parent: node, state, open: [...open], depth });
            }
        }
        if (!CONTAINERS.has(child.kind)) {
            break;
        }
        path.push(child);
        node = child;
    }
    return { candidates, path };
}

/** Where a region's tokens start and end in the old token list, and its old range. */
interface Bounds {
    start: number;
    end: number;
    firstToken: number;
    endToken: number;
}

/**
 * The region's bounds when the edit is inside it, away from its delimiters and its first line,
 * and nothing before it read into it; otherwise undefined.
 */
function reusableBounds(
    previous: ParseResult,
    data: ParseData,
    candidate: Candidate,
    text: string,
    from: number,
    to: number,
): Bounds | undefined {
    const { node, state } = candidate;
    const { start, end } = node;
    const old = previous.text;
    if (state.narrowed || state.addsPrefixes || state.changesFlags) {
        return undefined;
    }
    const firstToken = tokenStartingAt(previous.tokens, start);
    const endToken = tokenStartingAt(previous.tokens, end, true);
    if (firstToken < 0 || endToken < 0) {
        return undefined;
    }
    if (candidate.kind === "block") {
        // Inside the braces, which stay.
        if (old[start] !== "{" || old[end - 1] !== "}" || from < start + 1 || to > end - 1) {
            return undefined;
        }
        const last = previous.tokens[endToken - 1];
        if (last.kind !== "punctuation" || last.start !== end - 1) {
            return undefined;
        }
    } else {
        // Inside the body, between the start tag's `>` and the end tag.
        if (node.kind !== "Tag" || node.endTag === undefined || to > node.endTag.start) {
            return undefined;
        }
        let bodyStart = -1;
        for (let k = firstToken; k < endToken; k++) {
            if (previous.tokens[k].kind === "tagClose") {
                bodyStart = previous.tokens[k].end;
                break;
            }
        }
        if (bodyStart < 0 || from < bodyStart) {
            return undefined;
        }
    }
    // A block's first line stays as it was: some statement rules before it read to the end of
    // that line (`word attributes {` of a misspelled component). Nothing in a template reads past
    // a tag's `<` before it parses the tag, and the start tag itself stays (checked above), so
    // a tag body may be edited on the start tag's line.
    if (
        candidate.kind === "block" &&
        from <= lineEnd(old, start) &&
        old.slice(start, lineEnd(old, start)) !== text.slice(start, lineEnd(text, start))
    ) {
        return undefined;
    }
    // No prescan from before the region read into it: what it found (or didn't) there decided
    // how the text before was read.
    const { scans } = data;
    for (let k = 0; k < scans.length; k += 2) {
        if (scans[k] < start && scans[k + 1] >= start) {
            return undefined;
        }
    }
    // The errors partition at the region: those inside it are exactly the ones its parse
    // reported (so they can be replaced), none from outside spans into it, and nothing before it
    // was left open (an unclosed string, comment or tag may end anywhere after it).
    let inside = 0;
    for (const error of data.rawErrors) {
        if (error.start > start && error.start < end) {
            inside++;
        } else if (error.start <= start) {
            if (error.end > start && error.end < end) {
                return undefined;
            }
            if (error.code === "unclosed" && error.start < start) {
                return undefined;
            }
        }
    }
    if (inside !== state.errors) {
        return undefined;
    }
    return { start, end, firstToken, endToken };
}

/** The offset of the first line break at or after `i`, or the end of `text`. */
function lineEnd(text: string, i: number): number {
    while (i < text.length && text[i] !== "\n" && text[i] !== "\r") {
        i++;
    }
    return i;
}

/**
 * The index of the token starting at `offset` (with `after`: the index after the token ending at
 * `offset`), or -1.
 */
function tokenStartingAt(tokens: readonly Token[], offset: number, after = false): number {
    let low = 0;
    let high = tokens.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (tokens[mid].start < offset) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    if (after) {
        if (low === tokens.length) {
            return tokens.length > 0 && tokens[low - 1].end === offset ? low : -1;
        }
        return tokens[low].start === offset ? low : -1;
    }
    return low < tokens.length && tokens[low].start === offset ? low : -1;
}

/** A region parsed again, in the new text. */
interface Region {
    node: Node;
    ctx: ParserContext;
    /** The prescan budget it spent. */
    spent: number;
    /** A lower bound of the budget a full parse of the new text would leave. */
    budgetLeft: number;
}

/** How far the prescans from `[start, end)` read past `end`, in all (an upper bound of the cost). */
function scannedPast(scans: readonly number[], start: number, end: number): number {
    let past = 0;
    for (let k = 0; k < scans.length; k += 2) {
        if (scans[k] >= start && scans[k] < end && scans[k + 1] > end) {
            past += scans[k + 1] - end;
        }
    }
    return past;
}

/**
 * Parses the candidate's region of the new text in the state the full parse read it in.
 * Undefined when the result differs from what a full parse would give (try an enclosing
 * region); "full" when the whole file must be parsed.
 */
function parseCandidate(
    data: ParseData,
    candidate: Candidate,
    text: string,
    delta: number,
    options: ParseOptions,
): Region | "full" | undefined {
    const { node, state } = candidate;
    const newEnd = node.end + delta;
    const ctx = new ParserContext(text, {
        tags: options.tags,
        unquotedAttributeAsString: options.unquotedAttributeAsString ?? true,
    });
    const budget = ctx.prescanBudget;
    ctx.startRegion(node.start, state, data.prefixes);
    let parsed: Node;
    if (candidate.kind === "block") {
        parsed = reparseBlock(ctx, state.where ?? "other");
        // Closed by its own `}` (the block parser records only those).
        if (!regionStates.has(parsed)) {
            return undefined;
        }
    } else {
        const tag = reparseTag(ctx, candidate.open);
        if (tag === undefined || tag.tag.endTag === undefined) {
            return undefined;
        }
        // The tree keeps at most MAX_DEPTH nested tags: the tags around must stay under it. Only
        // the tags whose body holds this one count: the free-body tags before it in `open` close
        // implicitly, and their bodies become siblings, with no height of their own. The `+ 1` is
        // one level conservative: a region at exactly the limit falls back to a full parse, which
        // is always right, rather than risk a tree one level off from it.
        if (tag.height + candidate.depth + 1 > MAX_DEPTH) {
            return "full";
        }
        parsed = tag.tag;
    }
    if (ctx.degraded) {
        return "full";
    }
    if (
        ctx.pos !== newEnd ||
        parsed.end !== newEnd ||
        ctx.tagPrefixes.length !== state.prefixes ||
        !sameFlags(ctx.flags, state.flags)
    ) {
        return undefined;
    }
    for (const error of ctx.errors) {
        if (error.code === "tooDeep") {
            return "full";
        }
        if (error.start <= node.start || error.start >= newEnd) {
            return undefined;
        }
    }
    const spent = budget - ctx.prescanBudget;
    // What a full parse would have left, at least: it spends the new region's cost instead of
    // the old one's, and after the region it may have to scan again what the old region's
    // prescans read past its end (the new region's may save it some). The budget grows with the
    // text. Keep well clear of running it out, which would make that parse degraded.
    const budgetLeft =
        data.budgetLeft + 8 * delta + state.spent - scannedPast(data.scans, node.start, node.end) - spent;
    if (budgetLeft < text.length) {
        return "full";
    }
    return { node: parsed, ctx, spent, budgetLeft };
}

/** Puts the new region into the old result, shifting what follows it by `delta`. */
function splice(
    previous: ParseResult,
    data: ParseData,
    candidate: Candidate,
    bounds: Bounds,
    region: Region,
    text: string,
    delta: number,
    path: readonly Node[],
    parsers: Parsers,
): ParseResult {
    const { start, end } = bounds;
    const old = candidate.node;
    // From here on `previous` is being changed: it can't be reparsed again (a second reparse of
    // it, or one after this splice throws, is a full parse of its text, which stays as it was).
    parseData.delete(previous);
    previous.superseded = true;
    replaceChild(candidate.parent, old, region.node);
    if (delta !== 0) {
        shiftTree(previous.root, region.node, start, end, delta);
    }
    spliceFault?.();

    // The token list is reused, as the tree is: only the region's tokens are replaced.
    const tokens = previous.tokens;
    const added = region.ctx.tokens;
    const removed = bounds.endToken - bounds.firstToken;
    if (added.length <= 10000) {
        tokens.splice(bounds.firstToken, removed, ...added);
    } else {
        // Too many arguments for one call.
        const rest = tokens.splice(bounds.firstToken);
        for (const token of added) {
            tokens.push(token);
        }
        for (let k = removed; k < rest.length; k++) {
            tokens.push(rest[k]);
        }
    }
    if (delta !== 0) {
        for (let k = bounds.firstToken + added.length; k < tokens.length; k++) {
            const token = tokens[k];
            token.start += delta;
            token.end += delta;
        }
    }

    // Errors by position: those before the region were reported before it, and so on; the
    // sort in the filter keeps that order for ties.
    const before: SyntaxError[] = [];
    const after: SyntaxError[] = [];
    for (const error of data.rawErrors) {
        if (error.start <= start) {
            if (error.end >= end) {
                error.end += delta;
            }
            before.push(error);
        } else if (error.start >= end) {
            error.start += delta;
            error.end += delta;
            after.push(error);
        }
    }
    const rawErrors = [...before, ...region.ctx.errors, ...after];
    // The regions around keep their counts: they now hold the new region's errors, and spent
    // (at least) its budget. What it read past its end may save them as much afterwards.
    const changed = region.ctx.errors.length - candidate.state.errors;
    const newEnd = end + delta;
    const spentChange = region.spent - candidate.state.spent - scannedPast(region.ctx.scans, start, newEnd);
    for (const node of path) {
        if (node === old) {
            break;
        }
        const state = regionStates.get(node);
        if (state !== undefined) {
            state.errors += changed;
            state.spent += spentChange;
        }
    }

    const scans: number[] = [];
    for (let k = 0; k < data.scans.length; k += 2) {
        const s = data.scans[k];
        if (s < start) {
            scans.push(s, data.scans[k + 1]);
        } else if (s >= end) {
            scans.push(s + delta, data.scans[k + 1] + delta);
        }
    }
    for (const value of region.ctx.scans) {
        scans.push(value);
    }

    const lineIndex = previous.lineIndex.spliced(text, start, end, delta);
    const result: ParseResult = {
        text,
        kind: previous.kind,
        root: previous.root,
        tokens,
        errors: parsers.filter(rawErrors, lineIndex),
        lineIndex,
    };
    parseData.set(result, {
        rawErrors,
        scans,
        prefixes: data.prefixes,
        budgetLeft: region.budgetLeft,
    });
    return result;
}

/** Replaces `old` with `node` in whichever field of `parent` holds it. */
function replaceChild(parent: Node, old: Node, node: Node): void {
    const record = parent as unknown as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        const value = record[key];
        if (value === old) {
            record[key] = node;
            return;
        }
        if (Array.isArray(value)) {
            const index = value.indexOf(old);
            if (index >= 0) {
                value[index] = node;
                return;
            }
        }
    }
    throw new Error("the region's node is not a child of its parent");
}

/**
 * Adds `delta` to every offset at or after the old region's end, in the whole tree but the new
 * region. Subtrees that end before the region are left alone.
 */
function shiftTree(root: Node, skip: Node, start: number, end: number, delta: number): void {
    const stack: Node[] = [root];
    while (stack.length > 0) {
        const node = stack.pop()!;
        if (node === skip || node.end <= start) {
            continue;
        }
        // Every number in a node is an offset (`start`, `end`, `nameStart` and the like).
        const record = node as unknown as Record<string, unknown>;
        for (const key in record) {
            const value = record[key];
            if (typeof value === "number") {
                if (value >= end) {
                    record[key] = value + delta;
                }
            } else if (typeof value !== "object" || value === null) {
                continue;
            } else if (Array.isArray(value)) {
                for (const item of value) {
                    if (isNode(item)) {
                        stack.push(item);
                    }
                }
            } else if (isNode(value)) {
                stack.push(value);
            }
        }
    }
}

function isNode(value: unknown): value is Node {
    return typeof value === "object" && value !== null && typeof (value as { kind?: unknown }).kind === "string";
}
