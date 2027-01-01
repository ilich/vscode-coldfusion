// Shared helpers for the parser tests.

import * as assert from "node:assert/strict";
import {
    children,
    parse,
    walk,
    type Node,
    type ParseResult,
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
 * Throws an `AssertionError` unless: the tokens cover the text from 0 to its end without gaps or
 * empty tokens; the root covers the whole text; every node lies inside its parent and after its
 * previous sibling, in the field order of `children()` (which never sorts by offset, so swapped
 * or overlapping fields are caught); every `Missing` is zero width; every error lies inside the
 * text.
 */
export function checkInvariants(result: ParseResult): void {
    const { text, tokens, errors, root } = result;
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
