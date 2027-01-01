// Shared helpers for the parser tests.

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import type { DocsFile } from "../../docs/docsFile";
import {
    LineIndex,
    children,
    parse,
    walk,
    type Node,
    type ParseResult,
    sourceKindFor,
    tagTableFromDocs,
    type SourceKind,
    type TagSyntax,
    type TagSyntaxTable,
} from "../index";

/**
 * The tags the parser tests use, with the facts of Lucee's core-base.tld
 * (docs/parser/lucee-behaviour/01-tags.md §5.2 and 02-script-statements.md §5.5). `cfdump` is
 * not a core tag: it has only the docs body rule, like any extension tag.
 */
export const TEST_TAGS: TagSyntaxTable = new Map<string, TagSyntax>([
    ["cfoutput", { bodyContent: "must" }],
    ["cfset", { bodyContent: "empty", expressionAttribute: true }],
    ["cfif", { bodyContent: "must", expressionAttribute: true }],
    ["cfelseif", { bodyContent: "empty", expressionAttribute: true }],
    ["cfelse", { bodyContent: "empty" }],
    ["cfscript", { bodyContent: "tagdependent", scriptBody: true }],
    ["cfquery", { bodyContent: "free", script: "multiple" }],
    ["cfqueryparam", { bodyContent: "empty", script: "multiple" }],
    ["cfloop", { bodyContent: "must", script: "multiple" }],
    ["cffunction", { bodyContent: "must" }],
    ["cfargument", { bodyContent: "empty" }],
    ["cfcomponent", { bodyContent: "must", script: "multiple" }],
    ["cfinterface", { bodyContent: "must", script: "multiple" }],
    ["cfproperty", { bodyContent: "empty" }],
    ["cfreturn", { bodyContent: "empty", expressionAttribute: true }],
    ["cfinclude", { bodyContent: "empty", script: "single", scriptAttribute: "template" }],
    ["cflock", { bodyContent: "must", script: "multiple" }],
    ["cfhttp", { bodyContent: "free", script: "multiple" }],
    ["cfhttpparam", { bodyContent: "empty", script: "multiple" }],
    ["cfthrow", { bodyContent: "empty", script: "single", scriptAttribute: "message" }],
    ["cfrethrow", { bodyContent: "empty", script: "single" }],
    ["cfabort", { bodyContent: "empty", script: "single", scriptAttribute: "showerror" }],
    ["cfparam", { bodyContent: "free", script: "multiple" }],
    ["cfsavecontent", { bodyContent: "must", script: "multiple" }],
    ["cfdump", { bodyContent: "free" }],
    ["cftry", { bodyContent: "must" }],
    ["cfcatch", { bodyContent: "must" }],
    ["cffinally", { bodyContent: "must" }],
    ["cfswitch", { bodyContent: "must" }],
    ["cfcase", { bodyContent: "must" }],
    ["cfdefaultcase", { bodyContent: "must" }],
    ["cfimport", { bodyContent: "empty", script: "single", scriptAttribute: "path" }],
    ["cfprocessingdirective", { bodyContent: "free", script: "multiple" }],
    ["cfsilent", { bodyContent: "must", script: "single", scriptAttribute: "bufferoutput" }],
    ["cfbreak", { bodyContent: "empty", script: "single", scriptAttribute: "label", expressionAttribute: true }],
    ["cfcontinue", { bodyContent: "empty", script: "single", scriptAttribute: "label", expressionAttribute: true }],
    ["cfwhile", { bodyContent: "must" }],
    ["cfthread", { bodyContent: "free", script: "multiple" }],
    ["cftransaction", { bodyContent: "must", script: "multiple" }],
    ["cflocation", { bodyContent: "free", script: "multiple" }],
    ["cfsetting", { bodyContent: "free", script: "multiple" }],
    ["cfexit", { bodyContent: "empty", script: "single", scriptAttribute: "method" }],
    ["cfheader", { bodyContent: "free", script: "multiple" }],
    ["cfcontent", { bodyContent: "free", script: "multiple" }],
]);

const ROOT = path.join(__dirname, "..", "..", "..");
const FILES = path.join(ROOT, "resources", "test", "parser", "files");

/** The tag table of the real Lucee docs, as the extension uses it. */
export const LUCEE_TAGS: TagSyntaxTable = tagTableFromDocs(
    JSON.parse(fs.readFileSync(path.join(ROOT, "resources", "docs", "lucee.json"), "utf8")) as DocsFile,
);

/** The fixture files, with their text and how Lucee reads them. */
export function fixtures(): { name: string; text: string; kind: SourceKind }[] {
    return fs
        .readdirSync(FILES)
        .filter((name) => /\.(cfm|cfc|cfs)$/.test(name))
        .sort()
        .map((name) => {
            const text = fs.readFileSync(path.join(FILES, name), "utf8");
            return { name, text, kind: sourceKindFor(name, text) };
        });
}

/** Parses `text` with `TEST_TAGS`, checks the invariants and returns the result. */
export function parseText(text: string, kind: SourceKind = "template"): ParseResult {
    const result = parse(text, kind, { tags: TEST_TAGS });
    checkInvariants(result);
    return result;
}

function describeNode(node: Node): string {
    return `${node.kind} [${node.start}, ${node.end})`;
}

/**
 * Throws an `AssertionError` unless: the parser didn't throw (`crashed`); the errors are sorted by position; the tokens cover the text from 0 to its end without gaps or
 * empty tokens; the root covers the whole text; every node lies inside its parent and after its
 * previous sibling, in the field order of `children()` (which never sorts by offset, so swapped
 * or overlapping fields are caught); every `Missing` is zero width; every error lies inside the
 * text.
 */
export function checkInvariants(result: ParseResult): void {
    const { text, tokens, errors, root } = result;
    // The fallback for a parser that threw must never hide a bug in a test.
    assert.ok(result.crashed === undefined, `the parser threw: ${result.crashed}`);
    for (let k = 1; k < result.errors.length; k++) {
        assert.ok(result.errors[k - 1].start <= result.errors[k].start, "errors are sorted by position");
    }
    let pos = 0;
    for (const token of tokens) {
        assert.ok(token.start === pos, `token ${token.kind} [${token.start}, ${token.end}) should start at ${pos}`);
        assert.ok(token.end > token.start, `token ${token.kind} at ${token.start} is empty`);
        pos = token.end;
    }
    assert.ok(pos === text.length, `the tokens end at ${pos}, the text at ${text.length}`);
    assert.ok(
        root.start === 0 && root.end === text.length,
        `the root is ${describeNode(root)}, the text has ${text.length} characters`,
    );
    walk(root, (node) => {
        assert.ok(node.start <= node.end, `${describeNode(node)} ends before it starts`);
        if (node.kind === "Missing") {
            assert.ok(node.start === node.end, `${describeNode(node)} is not zero width`);
        }
        let previousEnd = node.start;
        for (const child of children(node)) {
            assert.ok(
                child.start >= node.start && child.end <= node.end,
                `${describeNode(child)} lies outside its parent ${describeNode(node)}`,
            );
            assert.ok(
                child.start >= previousEnd,
                `${describeNode(child)} overlaps or precedes its previous sibling in ${describeNode(node)}`,
            );
            previousEnd = child.end;
        }
    });
    for (const error of errors) {
        assert.ok(
            error.start >= 0 && error.start <= error.end && error.end <= text.length,
            `error "${error.message}" [${error.start}, ${error.end}) lies outside the text`,
        );
    }
}

function atom(value: string): string {
    return value === "" || /[\s()"\\[\]]/.test(value) ? JSON.stringify(value) : value;
}

/**
 * A compact S-expression of a tree for readable assertions, such as
 * `(Binary PLUS (Identifier a) (NumberLiteral 1))`. Each node shows its kind, its string fields,
 * the names of its true boolean fields (a `BooleanLiteral` shows its value), its non-empty
 * string lists as `[a b]`, then its children. Offsets are left out. With `source`, `Text`,
 * `Comment` and `ErrorNode` also show their text.
 */
export function dump(node: Node, source?: string): string {
    const parts: string[] = [node.kind];
    for (const [key, value] of Object.entries(node)) {
        if (key === "kind" || key === "start" || key === "end") {
            continue;
        }
        if (typeof value === "string") {
            parts.push(atom(value));
        } else if (typeof value === "boolean") {
            if (node.kind === "BooleanLiteral") {
                parts.push(String(value));
            } else if (value) {
                parts.push(key);
            }
        } else if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) {
            parts.push(`[${value.map(atom).join(" ")}]`);
        }
    }
    if (source !== undefined && (node.kind === "Text" || node.kind === "Comment" || node.kind === "ErrorNode")) {
        parts.push(JSON.stringify(source.slice(node.start, node.end)));
    }
    for (const child of children(node)) {
        parts.push(dump(child, source));
    }
    return `(${parts.join(" ")})`;
}

/**
 * A declaration in a tree: a script component or function, or a cfcomponent or cffunction tag.
 * `lines` are the lines where it and the nodes around it start: a change there can change what
 * it is (`new component {` becoming `new compnent {`), so it counts as touching it.
 */
export interface Declaration {
    key: string;
    start: number;
    end: number;
    lines: Set<number>;
}

export function declarations(result: ParseResult): Declaration[] {
    const found: Declaration[] = [];
    const parents = new Map<Node, Node | undefined>();
    const lines = new LineIndex(result.text);
    const headerLines = (node: Node): Set<number> => {
        const set = new Set<number>();
        for (let n: Node | undefined = node; n && n !== result.root; n = parents.get(n)) {
            set.add(lines.positionAt(n.start).line);
        }
        return set;
    };
    walk(result.root, (node, parent) => {
        parents.set(node, parent);
        let key: string | undefined;
        if (node.kind === "FunctionDeclaration" && node.name.kind === "Identifier") {
            key = `function ${node.name.name}`;
        } else if (node.kind === "ComponentDeclaration") {
            key = node.keyword;
        } else if (node.kind === "Tag" && (node.name === "cffunction" || node.name === "cfcomponent")) {
            const name = node.attributes.find((a) => a.name.toLowerCase() === "name")?.value;
            key = `${node.name} ${name ? result.text.slice(name.start, name.end) : ""}`;
        }
        if (key !== undefined) {
            // An inline component starts after its keyword: take the `new` expression's start.
            const start = parent?.kind === "New" ? parent.start : node.start;
            found.push({ key, start, end: node.end, lines: headerLines(node) });
        }
    });
    return found;
}

/**
 * Where the rest of the text stopped being code: an unclosed comment or tag island runs to the
 * end, in Lucee too, so nothing after it can be kept. The end of the text when there is none.
 */
export function swallowedFrom(result: ParseResult): number {
    const { text } = result;
    for (const token of result.tokens) {
        const t = text.slice(token.start, token.end);
        if (
            token.end === text.length &&
            (((token.kind === "blockComment" || token.kind === "docComment") && !(t.length >= 4 && t.endsWith("*/"))) ||
                (token.kind === "cfmlComment" && !t.endsWith("--->")))
        ) {
            return token.start;
        }
    }
    let from = text.length;
    walk(result.root, (node) => {
        if (node.kind === "TagIsland" && node.end === text.length && !text.endsWith("```")) {
            from = Math.min(from, node.start);
        }
    });
    return from;
}

export function count(keys: readonly string[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const key of keys) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
}

/** A module that a source file loads: the specifier, and how it is loaded. */
export interface ModuleReference {
    specifier: string;
    /** `import type … from`, which TypeScript erases. */
    typeOnly: boolean;
    /** `import(…)` or `require(…)`; the specifier is "" when it isn't a string literal. */
    dynamic: boolean;
}

/**
 * Every module that TypeScript source `text` loads: `import … from`, `export … from` and side-effect `import "…"`,
 * in either quote style, and every call of `import(…)` or `require(…)`. For the check that the parser runs outside
 * VS Code.
 */
export function moduleReferences(text: string): ModuleReference[] {
    const found: ModuleReference[] = [];
    const fromClause = /^[ \t]*(import|export)\b([^;'"`]*?)\bfrom\s*(["'])(.*?)\3/gm;
    for (const match of text.matchAll(fromClause)) {
        const typeOnly = match[1] === "import" && /^\s+type\b/.test(match[2]);
        found.push({ specifier: match[4], typeOnly, dynamic: false });
    }
    for (const match of text.matchAll(/^[ \t]*import\s*(["'])(.*?)\1/gm)) {
        found.push({ specifier: match[2], typeOnly: false, dynamic: false });
    }
    for (const match of text.matchAll(/\b(?:import|require)\s*\(\s*(?:(["'`])(.*?)\1)?/g)) {
        found.push({ specifier: match[2] ?? "", typeOnly: false, dynamic: true });
    }
    return found;
}
