import * as assert from "assert";
import * as vscode from "vscode";
import type { DocEntry, DocsFile } from "../docs/docsFile";
import { LuceeDocs } from "../docs/LuceeDocs";
import { LuceeDocsHoverProvider, TargetVersions } from "../docs/LuceeDocsHoverProvider";
import { openCfml } from "./helpers";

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

function docsOf(file: Partial<DocsFile>): LuceeDocs {
    return new LuceeDocs({ functions: [], tags: [], ...file });
}

const baseDocs = docsOf({
    functions: [
        entry("len", { returns: "numeric", params: [{ name: "value", type: "string", required: true }] }),
        entry("structAppend", { member: { name: "append", type: "struct" } }),
        entry("arrayAppend", { member: { name: "append", type: "array" } }),
    ],
    tags: [
        entry("cfquery", {
            syntax: "<cfquery>",
            params: [
                { name: "name", type: "string", required: false },
                { name: "datasource", type: "string", required: false, aliases: ["ds"] },
            ],
        }),
    ],
});

async function hoverText(
    docs: LuceeDocs,
    content: string,
    target: string | undefined = undefined,
): Promise<string | undefined> {
    const { document, position } = await openCfml(content);
    const provider = new LuceeDocsHoverProvider(
        async () => docs,
        () => target,
    );
    const hover = await provider.provideHover(document, position);
    if (!hover) {
        return undefined;
    }

    return hover.contents.map((c) => (typeof c === "string" ? c : c.value)).join("\n");
}

suite("Lucee docs hover", () => {
    test("hover on a function shows syntax, description, parameters, returns and the link", async () => {
        const text = await hoverText(baseDocs, "<cfscript>x = le|n(y);</cfscript>");
        assert.ok(text?.includes("len(x)"));
        assert.ok(text?.includes("About len."));
        assert.ok(text?.includes("value"));
        assert.ok(text?.includes("**Returns:** numeric"));
        assert.ok(text?.includes("[Lucee documentation](https://docs.lucee.org/"));
    });

    test("member hover lists every matching built-in", async () => {
        const text = await hoverText(baseDocs, "<cfscript>items.app|end(x);</cfscript>");
        assert.ok(text?.includes("arrayAppend"));
        assert.ok(text?.includes("structAppend"));
        assert.ok(text?.includes("---"));
    });

    test("tag and attribute hovers", async () => {
        const tag = await hoverText(baseDocs, `<cfque|ry datasource="x">`);
        assert.ok(tag?.includes("<cfquery>"));

        const attribute = await hoverText(baseDocs, `<cfquery datasou|rce="x">`);
        assert.ok(attribute?.includes("datasource"));
        assert.ok(!attribute?.includes("name"));
    });

    test("warns at the top when the function is newer than server.json's version", async () => {
        const docs = docsOf({ functions: [entry("len", { since: "7.0.2.94" })] });
        const text = await hoverText(docs, "<cfscript>le|n(y);</cfscript>", "6.2");
        assert.ok(text?.startsWith("Needs Lucee 7.0.2. This project uses Lucee 6.2 (server.json)."), text);
    });

    test("no warning for latest Lucee or a newer target", async () => {
        const docs = docsOf({ functions: [entry("len", { since: "7.0.2.94" })] });
        for (const target of [undefined, "7.1"]) {
            const text = await hoverText(docs, "<cfscript>le|n(y);</cfscript>", target);
            assert.ok(!text?.includes("Needs Lucee"), text);
            assert.ok(text?.includes("Introduced in Lucee 7.0.2"), text);
        }
    });

    test("a newer optional parameter is noted next to it, not at the top", async () => {
        const docs = docsOf({
            functions: [
                entry("len", { params: [{ name: "extra", type: "string", required: false, since: "7.0.0.1" }] }),
            ],
        });
        const text = await hoverText(docs, "<cfscript>le|n(y);</cfscript>", "6.2");
        assert.ok(text?.includes("needs Lucee 7.0.0"), text);
        assert.ok(!text?.startsWith("Needs Lucee"), text);
    });

    test("no hover for a function defined in the document", async () => {
        const text = await hoverText(baseDocs, "<cfscript>function len() {} le|n();</cfscript>");
        assert.strictEqual(text, undefined);
    });

    test("no hover for unknown names", async () => {
        const text = await hoverText(baseDocs, "<cfscript>myTh|ing();</cfscript>");
        assert.strictEqual(text, undefined);
    });

    test("hover works in an untitled document with the real target lookup", async () => {
        const { document, position } = await openCfml("<cfscript>le|n(y);</cfscript>");
        const targets = new TargetVersions();
        assert.strictEqual(targets.get(document), undefined);

        const provider = new LuceeDocsHoverProvider(
            async () => baseDocs,
            (d) => targets.get(d),
        );
        const hover = await provider.provideHover(document, position);
        assert.ok(hover);
        const value = (hover.contents[0] as vscode.MarkdownString).value;
        assert.ok(value.includes("len(x)"));
        assert.ok(!value.includes("Needs Lucee"));
    });
});
