import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { DocsFile } from "../../docs/docsFile";
import * as publicApi from "../index";
import {
    LineIndex,
    children,
    firstErrorPerLine,
    reparse,
    sourceKindFor,
    tagTableFromDocs,
    walk,
    type Expression,
    type Node,
    type ParseOptions,
    type ParseResult,
} from "../index";
import { ParserContext } from "../internal";
import { TEST_TAGS, checkInvariants, dump, moduleReferences, parseText, type ModuleReference } from "./helpers";

const OPTIONS: Required<ParseOptions> = { tags: TEST_TAGS, unquotedAttributeAsString: true };

function context(text: string): ParserContext {
    return new ParserContext(text, OPTIONS);
}

/** The text of the tokens, joined, must be the text itself and the ranges must touch. */
function assertContiguous(ctx: ParserContext, upTo: number): void {
    let pos = 0;
    for (const token of ctx.tokens) {
        assert.equal(token.start, pos, `token ${token.kind} starts at ${token.start}, expected ${pos}`);
        assert.ok(token.end > token.start, `token ${token.kind} at ${token.start} is empty`);
        pos = token.end;
    }
    assert.equal(pos, upTo);
}

describe("LineIndex", () => {
    it("treats \\r\\n, \\n and \\r as one line break each", () => {
        const index = new LineIndex("a\r\nb\nc\rd");
        assert.equal(index.lineCount, 4);
        assert.deepEqual(index.positionAt(0), { line: 0, character: 0 });
        assert.deepEqual(index.positionAt(3), { line: 1, character: 0 });
        assert.deepEqual(index.positionAt(5), { line: 2, character: 0 });
        assert.deepEqual(index.positionAt(7), { line: 3, character: 0 });
        assert.deepEqual(index.positionAt(8), { line: 3, character: 1 });
        assert.equal(index.offsetAt(1, 0), 3);
        // The text is 8 characters long, so line 3, character 1 is its end.
        assert.equal(index.offsetAt(3, 1), 8);
    });

    it("clamps positions and offsets", () => {
        const index = new LineIndex("ab\r\ncd");
        assert.deepEqual(index.positionAt(-5), { line: 0, character: 0 });
        assert.deepEqual(index.positionAt(100), { line: 1, character: 2 });
        assert.equal(index.offsetAt(0, 50), 2, "past the end of a line is the end of its content");
        assert.equal(index.offsetAt(9, 0), 6);
        assert.equal(index.offsetAt(-1, 0), 0);
    });

    it("counts a BOM as character 0", () => {
        const index = new LineIndex("\uFEFFab\ncd");
        assert.deepEqual(index.positionAt(1), { line: 0, character: 1 });
        assert.deepEqual(index.positionAt(4), { line: 1, character: 0 });
        assert.equal(index.offsetAt(0, 0), 0);
    });

    it("counts UTF-16 code units, so an emoji is two characters", () => {
        const index = new LineIndex("😀x");
        assert.deepEqual(index.positionAt(2), { line: 0, character: 2 });
        assert.equal(index.offsetAt(0, 3), 3);
    });

    it("has one line for an empty text", () => {
        const index = new LineIndex("");
        assert.equal(index.lineCount, 1);
        assert.deepEqual(index.positionAt(0), { line: 0, character: 0 });
    });
});

describe("ParserContext", () => {
    it("take() and skipTrivia() produce contiguous tokens", () => {
        const text = "  a /* c */ // x\r\n<!--- <!--- n ---> ---> /** d */\tb";
        const ctx = context(text);
        ctx.skipTrivia("script");
        ctx.take("identifier", ctx.identifierLength());
        const result = ctx.skipTrivia("script");
        assert.equal(result.newline, false, "the line break is hidden by the comments after it");
        ctx.take("identifier", 1);
        assert.ok(ctx.eof);
        assertContiguous(ctx, text.length);
        assert.deepEqual(
            ctx.tokens.map((t) => t.kind),
            [
                "whitespace",
                "identifier",
                "whitespace",
                "blockComment",
                "whitespace",
                "lineComment",
                "newline",
                "cfmlComment",
                "whitespace",
                "docComment",
                "whitespace",
                "identifier",
            ],
        );
    });

    it("skipTrivia() reports a line break before the next token", () => {
        const ctx = context("a // note\r\n  b");
        ctx.take("identifier", 1);
        assert.deepEqual(ctx.skipTrivia("script"), { newline: true });
        assert.equal(ctx.peek(), "b");
        const noBreak = context("a   b");
        noBreak.take("identifier", 1);
        assert.deepEqual(noBreak.skipTrivia("script"), { newline: false });
    });

    it("skipTrivia('tag') skips whitespace and CFML comments but not script comments", () => {
        const ctx = context(" <!--- c --->\n// x");
        ctx.skipTrivia("tag");
        assert.equal(ctx.pos, 14);
        assert.deepEqual(
            ctx.tokens.map((t) => t.kind),
            ["whitespace", "cfmlComment", "newline"],
        );
    });

    it("skipTrivia() ends an unclosed comment at the end with one error", () => {
        const ctx = context("/* never closed");
        ctx.skipTrivia("script");
        assert.ok(ctx.eof);
        assert.equal(ctx.errors.length, 1);
        assert.equal(ctx.errors[0].code, "unclosed");
        assertContiguous(ctx, ctx.text.length);
    });

    it("take() never splits a surrogate pair", () => {
        const ctx = context("😀x");
        const token = ctx.take("text", 1);
        assert.deepEqual([token.start, token.end], [0, 2]);
        assert.equal(ctx.pos, 2);
    });

    it("take() stops at the end of the region", () => {
        const ctx = new ParserContext("abcdef", OPTIONS, 1, 4);
        assert.equal(ctx.pos, 1);
        assert.equal(ctx.peek(3), "");
        const token = ctx.take("text", 10);
        assert.deepEqual([token.start, token.end], [1, 4]);
        assert.ok(ctx.eof);
    });

    it("at() and atWord() match case-insensitively", () => {
        const ctx = context("Function foo");
        assert.ok(ctx.at("function"));
        assert.ok(ctx.at("FUNC"));
        assert.ok(ctx.atWord("function"));
        assert.ok(!ctx.atWord("func"));
        assert.ok(!ctx.at("function foo bar"));
    });

    it("identifierLength() follows the expression identifier rule", () => {
        assert.equal(context("_a$1€£ b").identifierLength(), 6);
        assert.equal(context("1abc").identifierLength(), 0);
        assert.equal(context("a-b").identifierLength(), 1);
        assert.equal(context("").identifierLength(), 0);
    });

    it("mark() and reset() restore pos, tokens and errors", () => {
        const ctx = context("abc def");
        ctx.take("identifier", 3);
        const mark = ctx.mark();
        ctx.skipTrivia("script");
        ctx.take("identifier", 3);
        ctx.error("unexpected", "oops", 4, 7);
        assert.equal(ctx.tokens.length, 3);
        assert.equal(ctx.errors.length, 1);
        ctx.reset(mark);
        assert.equal(ctx.pos, 3);
        assert.equal(ctx.tokens.length, 1);
        assert.equal(ctx.errors.length, 0);
        // The suppression state is restored too: a new error is reported.
        ctx.error("unexpected", "again", 3, 4);
        assert.equal(ctx.errors.length, 1);
    });

    it("error() reports once until recover() has consumed something", () => {
        const ctx = context("x y ;\nz");
        ctx.error("expected", "expected a", 0, 0);
        ctx.error("expected", "expected b", 0, 0);
        assert.equal(ctx.errors.length, 1);
        const skipped = ctx.recover((c) => c.peek() === ";");
        assert.ok(skipped);
        assert.equal(skipped.kind, "ErrorNode");
        assert.deepEqual([skipped.start, skipped.end], [0, 4]);
        assert.equal(ctx.errors.length, 1, "the recovery of a reported error reports nothing");
        ctx.error("expected", "expected c", 6, 6);
        assert.equal(ctx.errors.length, 2);
    });

    it("keeps every error in the context; parse() shows the first per line", () => {
        const ctx = context("x y ;\r\nz w");
        ctx.forceError("unexpected", "a", 0, 1);
        ctx.forceError("unexpected", "b", 2, 3);
        ctx.forceError("unexpected", "c", 7, 8);
        ctx.forceError("unexpected", "d", 9, 10);
        assert.equal(ctx.errors.length, 4, "parse decisions see the true count");
        assert.deepEqual(
            firstErrorPerLine(ctx.errors, new LineIndex(ctx.text)).map((e) => e.message),
            ["a", "c"],
        );
    });

    it("recover() reports the skipped text when no error is pending", () => {
        const ctx = context("@@ ;");
        const skipped = ctx.recover((c) => c.peek() === ";");
        assert.ok(skipped);
        assert.equal(ctx.errors.length, 1);
        assert.equal(ctx.errors[0].code, "unexpected");
        assert.deepEqual([ctx.errors[0].start, ctx.errors[0].end], [0, 3]);
        assert.equal(
            ctx.recover((c) => c.peek() === ";"),
            undefined,
            "nothing to skip",
        );
        assertContiguous(ctx, 3);
    });

    it("recover() makes no progress when stop is true at the cursor, unless forced", () => {
        const ctx = context("}}x");
        assert.equal(
            ctx.recover((c) => c.peek() === "}"),
            undefined,
        );
        assert.equal(ctx.pos, 0);
        const forced = ctx.recover((c) => c.peek() === "}", { atLeastOne: true });
        assert.ok(forced);
        assert.deepEqual([forced.start, forced.end], [0, 1]);
        const rest = ctx.recover((c) => c.peek() === "}" || c.peek() === "x", { atLeastOne: true });
        assert.deepEqual([rest?.start, rest?.end], [1, 2]);
        assert.equal(ctx.recover(() => true, { atLeastOne: true })?.end, 3, "a forced word is skipped whole");
        assert.equal(
            ctx.recover(() => true, { atLeastOne: true }),
            undefined,
            "nothing left at the end",
        );
        assertContiguous(ctx, 3);
    });

    it("recover() never splits a surrogate pair, forced or not", () => {
        const ctx = context("😀😀;");
        const forced = ctx.recover(() => true, { atLeastOne: true });
        assert.deepEqual([forced?.start, forced?.end], [0, 2]);
        ctx.recover((c) => c.peek() === ";");
        assert.equal(ctx.pos, 4);
        for (const token of ctx.tokens) {
            assert.ok(token.end === 2 || token.end === 4, `token ends at ${token.end}`);
        }
    });

    it("recover() skips whole words", () => {
        const ctx = context("gif if");
        ctx.recover((c) => c.atWord("if"));
        assert.equal(ctx.pos, 4);
    });

    it("missing() is a zero-width node with an error", () => {
        const ctx = context("a");
        ctx.take("identifier", 1);
        const missing = ctx.missing(")");
        assert.deepEqual(missing, { kind: "Missing", start: 1, end: 1, expected: ")" });
        assert.equal(ctx.errors.length, 1);
        assert.equal(ctx.errors[0].code, "expected");
        assert.match(ctx.errors[0].message, /\)/);
    });

    it("nest() stops at depth 500 and reports tooDeep once", () => {
        const ctx = context("x");
        let deepest = 0;
        let overflows = 0;
        const descend = (depth: number): number =>
            ctx.nest(
                () => {
                    deepest = Math.max(deepest, depth);
                    return depth < 600 ? descend(depth + 1) : depth;
                },
                () => {
                    overflows++;
                    return -1;
                },
            );
        assert.equal(descend(1), -1);
        assert.equal(deepest, 500);
        assert.equal(overflows, 1);
        assert.equal(ctx.errors.filter((e) => e.code === "tooDeep").length, 1);
        // Later overflows are not reported again.
        descend(1);
        assert.equal(ctx.errors.filter((e) => e.code === "tooDeep").length, 1);
    });

    it("commentClose() finds what indexOf() finds, whatever order it is asked in", () => {
        const text = "a */ b /* c **/ d * / e */x/*";
        const ctx = context(text);
        // Forward, backward and repeated questions, as a parse's look-aheads and resets ask them.
        const order = [0, 3, 5, 20, 2, 14, 13, 1, 24, 25, 29, 30, 7, 7, 26, 0, 29];
        for (const i of order) {
            assert.equal(ctx.commentClose(i), text.indexOf("*/", i), `at ${i}`);
        }
    });

    it("withFlags() restores the flags", () => {
        const ctx = context("");
        assert.equal(ctx.flags.hashes, false);
        const inner = ctx.withFlags({ hashes: true }, () => ctx.flags.hashes && !ctx.flags.inFunction);
        assert.equal(inner, true);
        assert.equal(ctx.flags.hashes, false);
    });
});

describe("sourceKindFor", () => {
    it("reads .cfs files as script", () => {
        assert.equal(sourceKindFor("a.cfs", ""), "script");
        assert.equal(sourceKindFor("/x/A.CFS", "<cfoutput>"), "script");
    });

    it("reads a .cfc that starts with a script component as a component", () => {
        assert.equal(sourceKindFor("a.cfc", "/** x */ component {}"), "component");
        assert.equal(sourceKindFor("a.cfc", "\uFEFF// c\r\nabstract  component extends='b' {}"), "component");
        assert.equal(sourceKindFor("a.cfc", "import foo.bar;\ncomponent{}"), "component");
        assert.equal(sourceKindFor("a.cfc", "interface{ }"), "component");
        assert.equal(sourceKindFor("a.cfc", 'component { x = "<cfoutput>"; }'), "component");
        assert.equal(sourceKindFor("a.cfc", "x = 1;"), "component", "no <cf anywhere");
    });

    it("reads a .cfc with tags as a template", () => {
        assert.equal(sourceKindFor("a.cfc", "<cfcomponent>"), "template");
        assert.equal(sourceKindFor("a.cfc", "<!--- c ---> component { x = '<cf'; }"), "template");
        assert.equal(sourceKindFor("a.cfc", "/* unclosed component <cf"), "template");
    });

    it("reads everything else as a template", () => {
        assert.equal(sourceKindFor("a.cfm", "component {}"), "template");
        assert.equal(sourceKindFor("a.cfml", ""), "template");
    });
});

describe("parse", () => {
    it("returns an empty TemplateFile with no errors for an empty text", () => {
        const result = parseText("");
        assert.equal(result.root.kind, "TemplateFile");
        assert.deepEqual([result.root.start, result.root.end], [0, 0]);
        assert.deepEqual(result.root.body, []);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.tokens, []);
        assert.equal(result.lineIndex.lineCount, 1);
    });

    it("round-trips any input through the stubs", () => {
        for (const kind of ["template", "component", "script"] as const) {
            for (const text of ["<cfset x = 1>\r\n#y#", "component { }", "😀 /* ", "\uFEFFa\rb"]) {
                const result = parseText(text, kind);
                assert.equal(result.kind, kind);
                assert.equal(result.root.kind, kind === "template" ? "TemplateFile" : "ScriptFile");
                assert.equal(result.tokens.map((t) => text.slice(t.start, t.end)).join(""), text);
            }
        }
    });

    it("reparse() applies the changes and parses again", () => {
        const before = parseText("abc def");
        const after = reparse(
            before,
            [
                { start: 0, end: 1, text: "X" },
                { start: 4, end: 7, text: "" },
            ],
            { tags: TEST_TAGS },
        );
        assert.equal(after.text, "Xbc ");
        checkInvariants(after);
    });
});

describe("tagTableFromDocs", () => {
    it("maps the docs body rule when the tag has no tag syntax", () => {
        const entry = { syntax: "", description: "", params: [], url: "" };
        const docs: DocsFile = {
            functions: [],
            tags: [
                { ...entry, name: "cfA", body: "none" },
                { ...entry, name: "cfb", body: "optional" },
                { ...entry, name: "cfc", body: "required" },
                { ...entry, name: "cfd" },
            ],
        };
        const table = tagTableFromDocs(docs);
        assert.deepEqual(table.get("cfa"), { bodyContent: "empty" });
        assert.deepEqual(table.get("cfb"), { bodyContent: "free" });
        assert.deepEqual(table.get("cfc"), { bodyContent: "must" });
        assert.deepEqual(table.get("cfd"), { bodyContent: "free" });
    });

    it("uses the tag syntax when there is one", () => {
        const syntax = { bodyContent: "must" as const, script: "multiple" as const };
        const docs = {
            functions: [],
            tags: [
                {
                    name: "cflock",
                    syntax: "",
                    description: "",
                    params: [],
                    url: "",
                    body: "required" as const,
                    tagSyntax: syntax,
                },
            ],
        };
        assert.deepEqual(tagTableFromDocs(docs).get("cflock"), syntax);
    });

    it("adds the hidden core tags, which the docs don't list", () => {
        const table = tagTableFromDocs({ functions: [], tags: [] });
        assert.deepEqual(table.get("cfadmin"), { bodyContent: "empty", script: "multiple" });
        const docs: DocsFile = {
            functions: [],
            tags: [{ name: "cfadmin", syntax: "", description: "", params: [], url: "", body: "required" }],
        };
        assert.deepEqual(tagTableFromDocs(docs).get("cfadmin"), { bodyContent: "must" });
    });
});

describe("walk and the test helpers", () => {
    const tree: Node = {
        kind: "Binary",
        start: 0,
        end: 5,
        operator: "PLUS",
        left: { kind: "Identifier", start: 0, end: 1, name: "a" },
        right: { kind: "NumberLiteral", start: 4, end: 5, raw: "1" },
    };

    it("children() and walk() visit in source order", () => {
        assert.deepEqual(
            children(tree).map((n) => n.kind),
            ["Identifier", "NumberLiteral"],
        );
        const seen: string[] = [];
        walk(tree, (node, parent) => {
            seen.push(`${node.kind}<${parent?.kind ?? ""}`);
        });
        assert.deepEqual(seen, ["Binary<", "Identifier<Binary", "NumberLiteral<Binary"]);
        const pruned: string[] = [];
        walk(tree, (node) => {
            pruned.push(node.kind);
            return false;
        });
        assert.deepEqual(pruned, ["Binary"]);
    });

    it("dump() prints a compact S-expression", () => {
        assert.equal(dump(tree), "(Binary PLUS (Identifier a) (NumberLiteral 1))");
    });

    it("checkInvariants() rejects broken trees", () => {
        const result = parseText("a + 1", "script");
        const statement = { kind: "ExpressionStatement" as const, start: 0, end: 9, expression: tree as Expression };
        const broken: ParseResult = { ...result, root: { kind: "ScriptFile", start: 0, end: 5, body: [statement] } };
        assert.throws(() => checkInvariants(broken), assert.AssertionError);
        const gap = { ...result, tokens: [{ kind: "text" as const, start: 1, end: 5 }] };
        assert.throws(() => checkInvariants(gap), assert.AssertionError);
    });

    function scriptResult(text: string, expression: Expression): ParseResult {
        const result = parseText(text, "script");
        const statement = { kind: "ExpressionStatement" as const, start: 0, end: text.length, expression };
        return { ...result, root: { kind: "ScriptFile", start: 0, end: text.length, body: [statement] } };
    }

    it("checkInvariants() accepts a well-formed tree", () => {
        checkInvariants(scriptResult("a + 1", tree as Expression));
    });

    it("checkInvariants() rejects children out of source order", () => {
        const swapped: Expression = {
            kind: "Binary",
            start: 0,
            end: 5,
            operator: "PLUS",
            left: { kind: "NumberLiteral", start: 4, end: 5, raw: "1" },
            right: { kind: "Identifier", start: 0, end: 1, name: "a" },
        };
        assert.throws(() => checkInvariants(scriptResult("a + 1", swapped)), assert.AssertionError);
    });

    it("checkInvariants() rejects overlapping children", () => {
        const overlap: Expression = {
            kind: "Binary",
            start: 0,
            end: 5,
            operator: "PLUS",
            left: { kind: "Identifier", start: 0, end: 3, name: "a" },
            right: { kind: "NumberLiteral", start: 2, end: 5, raw: "1" },
        };
        assert.throws(() => checkInvariants(scriptResult("a + 1", overlap)), assert.AssertionError);
    });

    it("checkInvariants() rejects a Missing that isn't zero width", () => {
        const wide: Expression = { kind: "Missing", start: 0, end: 2, expected: "x" };
        assert.throws(() => checkInvariants(scriptResult("a + 1", wide)), assert.AssertionError);
    });

    it("checkInvariants() rejects an error outside the text", () => {
        const result = parseText("abc");
        const bad = { ...result, errors: [{ code: "unexpected" as const, message: "x", start: 2, end: 9 }] };
        assert.throws(() => checkInvariants(bad), assert.AssertionError);
    });

    it("children() orders a function's fields by source, not declaration", () => {
        const fn: Node = {
            kind: "FunctionDeclaration",
            start: 0,
            end: 30,
            name: { kind: "Identifier", start: 16, end: 17, name: "f" },
            modifiers: [],
            returnType: { kind: "TypeName", start: 7, end: 13, text: "string" },
            params: [],
            attributes: [],
            body: { kind: "Block", start: 20, end: 22, body: [] },
            docComment: { kind: "DocComment", start: 0, end: 6, text: "/** */" },
        };
        assert.deepEqual(
            children(fn).map((n) => n.kind),
            ["DocComment", "TypeName", "Identifier", "Block"],
        );
    });
});

describe("public API", () => {
    it("exports only what an editor consumer needs; the internals are in internal.ts", () => {
        assert.deepEqual(Object.keys(publicApi).sort(), [
            "LineIndex",
            "children",
            "firstErrorPerLine",
            "isTrivia",
            "parse",
            "reparse",
            "sourceKindFor",
            "tagTableFromDocs",
            "walk",
        ]);
    });
});

describe("parser imports", () => {
    /** Own modules, and the docs file's types (erased, so nothing is loaded). */
    function allowed(reference: ModuleReference): boolean {
        if (reference.dynamic) {
            return false;
        }
        return (
            reference.specifier.startsWith("./") || (reference.specifier === "../docs/docsFile" && reference.typeOnly)
        );
    }

    it("finds every way a file loads a module", () => {
        const text = [
            'import "vscode";',
            "import 'node:fs';",
            "import * as os from 'os';",
            'import type { A } from "./ast";',
            "import type {",
            "    DocsFile,",
            '} from "../docs/docsFile";',
            'import { DocEntry } from "../docs/docsFile";',
            'export * from "./walk";',
            "export { x } from 'node:path';",
            'const p = import("node:child_process");',
            "const q = require('crypto');",
            "const r = require(name);",
            'export const s = "not from here";',
        ].join("\n");
        const found = moduleReferences(text).map((reference) => ({ ...reference, allowed: allowed(reference) }));
        const byName = (specifier: string) => found.filter((reference) => reference.specifier === specifier);
        assert.deepEqual(
            found
                .filter((reference) => reference.allowed)
                .map((reference) => reference.specifier)
                .sort(),
            ["../docs/docsFile", "./ast", "./walk"],
        );
        for (const specifier of ["vscode", "node:fs", "os", "node:path", "node:child_process", "crypto", ""]) {
            assert.ok(byName(specifier).length > 0, `finds ${specifier || "require(name)"}`);
            assert.ok(
                byName(specifier).every((reference) => !reference.allowed),
                `rejects ${specifier}`,
            );
        }
        assert.equal(byName("../docs/docsFile").filter((reference) => !reference.allowed).length, 1, "a value import");
        assert.equal(byName("not from here").length, 0);
    });

    it("imports only its own modules and the docs file types, so it runs outside VS Code", () => {
        const dir = path.join(__dirname, "..", "..", "..", "src", "parser");
        for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".ts"))) {
            const text = fs.readFileSync(path.join(dir, file), "utf8");
            for (const reference of moduleReferences(text)) {
                assert.ok(allowed(reference), `${file} loads "${reference.specifier}"`);
            }
        }
    });
});
