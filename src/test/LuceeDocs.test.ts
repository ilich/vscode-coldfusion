import * as assert from "assert";
import type { DocEntry, DocsFile } from "../docs/docsFile";
import { LuceeDocs } from "../docs/LuceeDocs";

function entry(name: string, extra: Partial<DocEntry> = {}): DocEntry {
    return { name, syntax: `${name}()`, description: "", params: [], url: `https://docs.lucee.org/${name}`, ...extra };
}

const file: DocsFile = {
    functions: [
        entry("structAppend", { member: { name: "append", type: "struct" } }),
        entry("arrayAppend", { member: { name: "append", type: "array" } }),
        entry("len"),
    ],
    tags: [entry("cfquery"), entry("cfabort")],
};

suite("LuceeDocs", () => {
    const docs = new LuceeDocs(file);

    test("functions are found case-insensitively", () => {
        assert.strictEqual(docs.function("ARRAYAPPEND")?.name, "arrayAppend");
        assert.strictEqual(docs.function("nope"), undefined);
    });

    test("tags are found with or without the cf prefix", () => {
        assert.strictEqual(docs.tag("query")?.name, "cfquery");
        assert.strictEqual(docs.tag("CFQuery")?.name, "cfquery");
        assert.strictEqual(docs.tag("nope"), undefined);
    });

    test("members returns every function with that member name", () => {
        assert.deepStrictEqual(
            docs.members("Append").map((e) => e.name),
            ["arrayAppend", "structAppend"],
        );
        assert.deepStrictEqual(docs.members("nope"), []);
    });

    test("all lists functions then tags, each sorted by name", () => {
        assert.deepStrictEqual(
            docs.all().map((e) => e.name),
            ["arrayAppend", "len", "structAppend", "cfabort", "cfquery"],
        );
    });

    test("load reads the bundled docs file", async () => {
        const loaded = await LuceeDocs.load();
        assert.ok(loaded?.function("arrayAppend")?.url.startsWith("https://docs.lucee.org/"));
    });
});
