// Tokenizes CFML samples with the real grammar (syntaxes/cfml.tmLanguage) and the JavaScript
// and SQL grammars built into VS Code, then checks the scopes of individual tokens.
import * as assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { hasScope, type Token, token, tokenize } from "./grammar-harness.mts";

function lines(...source: string[]): string {
    return source.join("\n");
}

describe("CFML grammar baseline", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                "<cfset x = 1>",
                "<cfscript>",
                "var total = arrayReduce(items, function(a, b) { return a + b; }, 0);",
                'if (x eq 1) { writeOutput("#x#"); }',
                "</cfscript>",
                '<div class="box">text</div>',
            ),
        );
    });

    test("colors CFML tag names", () => {
        assert.ok(hasScope(token(t, 0, "cfset"), "entity.name.tag.cfml"));
    });

    test("colors CFScript keywords and built-in functions", () => {
        assert.ok(hasScope(token(t, 2, "var"), "storage.type.cfml"));
        assert.ok(hasScope(token(t, 2, "arrayReduce"), "support.function.cfml"));
    });

    test("colors CFML operators and #expressions# in CFScript", () => {
        assert.ok(hasScope(token(t, 3, "eq"), "keyword.operator.decision.cfml"));
        assert.ok(hasScope(token(t, 3, "#"), "constant.character.hash.cfml"));
    });

    test("returns to markup after </cfscript>", () => {
        const div = token(t, 5, "div");
        assert.ok(hasScope(div, "entity.name.tag"));
        assert.ok(!hasScope(div, "source.cfml.script"));
    });
});
