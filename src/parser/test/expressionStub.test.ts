// Tests of the interim expression stub. Task 4 replaces the stub and deletes this file.

import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Expression, ScriptFile, Statement } from "../ast";
import { ParserContext } from "../context";
import { parseExpression, type ExpressionStops } from "../expressions";
import { LineIndex } from "../lineIndex";
import { checkInvariants, dump, TEST_TAGS } from "./helpers";

/** Parses one expression and returns it with the text left after it. */
function run(text: string, stops?: ExpressionStops): { node: Expression; rest: string } {
    const ctx = new ParserContext(text, { tags: TEST_TAGS, unquotedAttributeAsString: true });
    const node = parseExpression(ctx, stops);
    const rest = text.slice(ctx.pos);
    ctx.take("text", ctx.end - ctx.pos);
    const root: ScriptFile = {
        kind: "ScriptFile",
        start: 0,
        end: text.length,
        body: [node as unknown as Statement],
    };
    checkInvariants({
        text,
        kind: "script",
        root,
        tokens: ctx.tokens,
        errors: ctx.errors,
        lineIndex: new LineIndex(text),
    });
    return { node, rest };
}

function d(text: string, stops?: ExpressionStops): string {
    return dump(run(text, stops).node, text);
}

describe("expression stub", () => {
    it("reads identifiers and keywords", () => {
        assert.equal(d("x"), "(Identifier x)");
        assert.equal(d("$a_1"), "(Identifier $a_1)");
        assert.equal(d("true"), "(BooleanLiteral true)");
        assert.equal(d("FALSE"), "(BooleanLiteral false)");
        assert.equal(d("null"), "(NullLiteral)");
        assert.equal(d("null.x").startsWith("(ErrorNode"), true);
        assert.equal(run("  x ;").rest, " ;");
    });

    it("reads numbers", () => {
        assert.equal(d("1.5"), "(NumberLiteral 1.5)");
        assert.equal(d(".5"), "(NumberLiteral .5)");
        assert.equal(d("1e3"), "(NumberLiteral 1e3)");
        assert.equal(d("1.5e-3"), "(NumberLiteral 1.5e-3)");
        assert.equal(run("1e").node.kind, "ErrorNode");
    });

    it("reads strings without interpolation", () => {
        assert.equal(d('"a"'), '(StringLiteral "\\"" (StringText a))');
        assert.equal(d("'it''s'"), "(StringLiteral ' (StringText it's))");
        assert.equal(d('""'), '(StringLiteral "\\"")');
        assert.equal(run('"a#b#"').node.kind, "ErrorNode");
        assert.equal(run('"open').node.kind, "ErrorNode");
    });

    it("reads an assignment", () => {
        assert.equal(d("x = 1"), "(Assignment ASSIGN (Identifier x) (NumberLiteral 1))");
        assert.equal(d("x=true"), "(Assignment ASSIGN (Identifier x) (BooleanLiteral true))");
        assert.equal(d("x == 1"), "(Identifier x)");
    });

    it("stops at the stop characters", () => {
        assert.equal(run("x;").rest, ";");
        assert.equal(run("f(a), b").rest, ", b");
        assert.equal(run("a.b + c)").rest, ")");
        assert.equal(run("a.b + c\nc").rest, "\nc");
        assert.equal(run("a.b + c {").rest, "{");
        assert.equal(run("a.b > c", { tagEnd: true }).rest, "> c");
        assert.equal(run("a.b#", { hashEnd: true }).rest, "#");
        assert.equal(run("a.b + c ]").rest, "]");
    });

    it("skips a balanced run as one ErrorNode", () => {
        const { node, rest } = run("f(a, (b))");
        assert.equal(node.kind, "ErrorNode");
        assert.equal(node.end, 9);
        assert.equal(rest, "");
        assert.equal(run("f(a, (b)) + 1;").rest, ";");
        assert.equal(run("a(')', 1)").node.end, 9);
    });

    it("returns Missing at a stop", () => {
        const { node, rest } = run(";");
        assert.equal(dump(node), '(Missing "an expression")');
        assert.equal(rest, ";");
        assert.equal(run("").node.kind, "Missing");
    });

    it("never splits a surrogate pair", () => {
        assert.equal(run("\u{1F600}x").node.kind, "ErrorNode");
        run('"\u{1F600}"');
        run("(\u{1F600}");
    });
});
