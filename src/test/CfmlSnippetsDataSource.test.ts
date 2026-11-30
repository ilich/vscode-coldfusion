import * as assert from "assert";
import { CfmlSnippetsDataSource, ISnippet } from "../data/CfmlSnippetsDataSource";

function assertValidSnippets(snippets: ISnippet[]) {
    for (const snippet of snippets) {
        assert.strictEqual(typeof snippet.prefix, "string", JSON.stringify(snippet));
        assert.ok(snippet.prefix.length > 0, JSON.stringify(snippet));
        assert.strictEqual(typeof snippet.body, "string", snippet.prefix);
        assert.strictEqual(typeof snippet.documentation, "string", snippet.prefix);
    }
}

suite("CfmlSnippetsDataSource", () => {
    test("loads function snippets", async () => {
        const { functions } = await new CfmlSnippetsDataSource().getSnippets();
        assert.ok(functions && functions.length > 0);
        assertValidSnippets(functions);
        const abs = functions.find((s) => s.prefix === "abs");
        assert.ok(abs);
        assert.strictEqual(abs.body, "abs(${1:number})");
    });

    test("loads tag snippets and appends the hand-written multi-tag snippets", async () => {
        const { tags } = await new CfmlSnippetsDataSource().getSnippets();
        assert.ok(tags && tags.length > 0);
        assertValidSnippets(tags);

        const prefixes = tags.map((s) => s.prefix);
        assert.ok(prefixes.includes("cfoutput"), "generated tag snippet");
        assert.ok(prefixes.includes("cfif/cfelse"), "hand-written snippet");
        assert.ok(prefixes.includes("cfloop: index loop"), "hand-written snippet");
    });

    test("every tag snippet starts with '<' so the provider can strip it", async () => {
        const { tags } = await new CfmlSnippetsDataSource().getSnippets();
        const bad = (tags ?? []).filter((s) => !s.body.startsWith("<")).map((s) => s.prefix);
        assert.deepStrictEqual(bad, []);
    });
});
