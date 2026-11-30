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

describe("<script> uses VS Code's JavaScript grammar", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                "<script>",
                "const total = items.reduce((a, b) => a + b, 0);",
                "class Cart { async load() { return `n=${total}`; } }",
                'function f() { if (x) { <cfif y>log("y");</cfif> } }',
                '$("#main").hide();',
                "</script>",
                "<p>after</p>",
                "<cfoutput>",
                "<script>",
                'var id = #url.id#; var t = `id=#url.id#`; var esc = "##";',
                "</script>",
                "</cfoutput>",
                "<p>end</p>",
            ),
        );
    });

    test("colors modern JavaScript", () => {
        assert.ok(hasScope(token(t, 1, "=>"), "storage.type.function.arrow.js"));
        assert.ok(hasScope(token(t, 2, "async"), "storage.modifier.async.js"));
        assert.ok(hasScope(token(t, 2, "n="), "string.template.js"));
    });

    test("colors CFML tags inside JavaScript at any depth", () => {
        assert.ok(hasScope(token(t, 3, "cfif", 0), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 3, "cfif", 1), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 3, "log"), "source.js"));
    });

    test("leaves # alone outside <cfoutput>, as in jQuery selectors", () => {
        assert.ok(t[4].every((tok) => !hasScope(tok, "constant.character.hash.cfml")));
        assert.ok(hasScope(token(t, 4, "hide"), "source.js"));
    });

    test("returns to markup after </script>", () => {
        const p = token(t, 6, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.js"));
    });

    test("colors #expressions# inside <cfoutput>, also in template literals", () => {
        assert.ok(hasScope(token(t, 9, "url", 0), "variable.language.scope.cfml"));
        assert.ok(hasScope(token(t, 9, "url", 1), "variable.language.scope.cfml"));
    });

    test("does not treat ## as the start of an expression", () => {
        assert.ok(t[9].every((tok) => !(tok.text === "##" && hasScope(tok, "constant.character.hash.cfml.start"))));
    });

    test("returns to markup after the block", () => {
        const p = token(t, 12, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.js"));
    });
});
