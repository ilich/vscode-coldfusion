import * as assert from "assert";
import type { DocEntry } from "../docs/docsFile";
import { LuceeDocs } from "../docs/LuceeDocs";
import { openLuceeDocs } from "../docs/openDocsCommand";
import { FakeUi } from "./fakeUi";
import { showCfml } from "./helpers";

function entry(name: string, extra: Partial<DocEntry> = {}): DocEntry {
    return {
        name,
        syntax: `${name}(x)`,
        description: `About ${name}.`,
        params: [],
        url: `https://docs.lucee.org/reference/${name}.html`,
        ...extra,
    };
}

const docs = new LuceeDocs({
    functions: [
        entry("arrayLen"),
        entry("structAppend", { member: { name: "append", type: "struct" } }),
        entry("arrayAppend", { member: { name: "append", type: "array" } }),
    ],
    tags: [
        entry("cfquery", {
            syntax: "<cfquery>",
            params: [{ name: "datasource", type: "string", required: false }],
        }),
    ],
});

const url = (name: string) => `https://docs.lucee.org/reference/${name}.html`;

suite("Open Lucee documentation command", () => {
    test("opens the function's page", async () => {
        const ui = new FakeUi();
        await openLuceeDocs(await showCfml("<cfset arrayL|en(x)>"), docs, ui);
        assert.deepStrictEqual(ui.opened, [url("arrayLen")]);
        assert.strictEqual(ui.offered.length, 0);
    });

    test("an attribute opens its tag's page", async () => {
        const ui = new FakeUi();
        await openLuceeDocs(await showCfml('<cfquery datas|ource="x"></cfquery>'), docs, ui);
        assert.deepStrictEqual(ui.opened, [url("cfquery")]);
        assert.strictEqual(ui.offered.length, 0);
    });

    test("several member functions: picks one", async () => {
        const ui = new FakeUi();
        ui.picks = ["structAppend"];
        await openLuceeDocs(await showCfml("<cfscript>items.app|end(x)</cfscript>"), docs, ui);
        assert.deepStrictEqual(ui.opened, [url("structAppend")]);
        assert.deepStrictEqual(
            ui.offered[0].map((i) => i.label),
            ["arrayAppend", "structAppend"],
        );
    });

    test("nothing at the cursor: picks from all docs", async () => {
        const ui = new FakeUi();
        await openLuceeDocs(await showCfml("<p>hel|lo</p>"), docs, ui);
        assert.strictEqual(ui.offered[0].length, docs.all().length);
        assert.strictEqual(ui.opened.length, 1);
    });

    test("an editor in another language is treated as no editor", async () => {
        const ui = new FakeUi();
        await openLuceeDocs(await showCfml("<cfset arrayL|en(x)>", "plaintext"), docs, ui);
        assert.strictEqual(ui.offered[0].length, docs.all().length);
        assert.deepStrictEqual(ui.opened.length, 1);
    });

    test("no editor: picks from all docs", async () => {
        const ui = new FakeUi();
        await openLuceeDocs(undefined, docs, ui);
        assert.strictEqual(ui.offered[0].length, docs.all().length);
    });

    test("dismissing the pick opens nothing", async () => {
        const ui = new FakeUi();
        ui.picks = [undefined];
        await openLuceeDocs(await showCfml("<p>hel|lo</p>"), docs, ui);
        assert.deepStrictEqual(ui.opened, []);
    });

    test("without docs, nothing happens", async () => {
        const ui = new FakeUi();
        await openLuceeDocs(await showCfml("<cfset arrayL|en(x)>"), undefined, ui);
        assert.deepStrictEqual(ui.opened, []);
        assert.strictEqual(ui.offered.length, 0);
    });
});
