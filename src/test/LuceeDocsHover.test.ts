import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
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

async function hoverTextInFile(docs: LuceeDocs, fileName: string, content: string): Promise<string | undefined> {
    const offset = content.indexOf("|");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfml-hover-"));
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, content.replace("|", ""));
    try {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        const provider = new LuceeDocsHoverProvider(
            async () => docs,
            () => undefined,
        );
        const hover = await provider.provideHover(document, document.positionAt(offset));
        return hover?.contents.map((c) => (typeof c === "string" ? c : c.value)).join("\n");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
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

    test("a .cfm page without CFML tags is markup: no hover in HTML or JavaScript", async () => {
        const docs = docsOf({
            functions: [entry("trim", { member: { name: "trim", type: "string" } }), entry("left")],
        });
        assert.strictEqual(await hoverText(docs, "<script>name.tr|im()</script>"), undefined);
        assert.strictEqual(await hoverText(docs, "<p>Turn le|ft (or right)</p>"), undefined);
        assert.strictEqual(await hoverTextInFile(docs, "page.cfm", "<p>Turn le|ft (or right)</p>"), undefined);
    });

    test("a script .cfc without tags still hovers; a .cfs (cfscript) too", async () => {
        const docs = docsOf({ functions: [entry("len")] });
        const cfc = await hoverTextInFile(docs, "Thing.cfc", "component { function f() { return le|n(x); } }");
        assert.ok(cfc?.includes("len(x)"), cfc);

        const { document, position } = await openCfml("x = le|n(y);", "cfscript");
        const provider = new LuceeDocsHoverProvider(
            async () => docs,
            () => undefined,
        );
        assert.ok(await provider.provideHover(document, position));
    });

    test("member hover is dropped when the document defines a function of that name", async () => {
        const text = await hoverText(baseDocs, "<cfscript>function append() {} items.app|end(x);</cfscript>");
        assert.strictEqual(text, undefined);
    });

    test("the full version is shown when its three-part form would not be newer than the target", async () => {
        const docs = docsOf({
            functions: [
                entry("len", {
                    since: "6.2.1.15",
                    params: [{ name: "p", type: "string", required: false, since: "6.2.1.15" }],
                }),
            ],
        });
        const text = await hoverText(docs, "<cfscript>le|n(y);</cfscript>", "6.2.1.10");
        assert.ok(text?.startsWith("Needs Lucee 6.2.1.15. This project uses Lucee 6.2.1.10 (server.json)."), text);
        assert.ok(text?.includes("_(needs Lucee 6.2.1.15)_"), text);
    });

    test("an attribute alias resolves to its parameter", async () => {
        const text = await hoverText(baseDocs, `<cfquery d|s="x">`);
        assert.ok(text?.includes("`datasource`"), text);
        assert.ok(text?.includes("alias `ds`"), text);
    });

    test("no hover while the setting is off", async () => {
        const { document, position } = await openCfml("<cfscript>le|n(y);</cfscript>");
        let enabled = false;
        const provider = new LuceeDocsHoverProvider(
            async () => baseDocs,
            () => undefined,
            () => enabled,
        );
        assert.strictEqual(await provider.provideHover(document, position), undefined);
        enabled = true;
        assert.ok(await provider.provideHover(document, position));
    });

    test("the registered hover is off by default and follows cfml.docs.hover.enabled", async () => {
        const setting = () => vscode.workspace.getConfiguration("cfml");
        const { document, position } = await openCfml("<cfscript>array|Append(a, 1);</cfscript>");
        const luceeHover = async () => {
            const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
                "vscode.executeHoverProvider",
                document.uri,
                position,
            );
            return hovers.some((h) =>
                h.contents.some((c) => (typeof c === "string" ? c : c.value).includes("[Lucee documentation]")),
            );
        };

        assert.strictEqual(setting().get("docs.hover.enabled"), false);
        assert.strictEqual(await luceeHover(), false);
        try {
            await setting().update("docs.hover.enabled", true, vscode.ConfigurationTarget.Global);
            assert.strictEqual(await luceeHover(), true);
        } finally {
            await setting().update("docs.hover.enabled", undefined, vscode.ConfigurationTarget.Global);
        }
    });

    suite("deprecations", () => {
        const deprecatedDocs = docsOf({
            functions: [
                entry("listTrim", {
                    description: "this function is deprecated, use instead ListCompact",
                    deprecated: "this function is deprecated, use instead ListCompact",
                }),
            ],
            tags: [
                entry("cfquery", {
                    syntax: "<cfquery>",
                    params: [
                        { name: "name", type: "string", required: false },
                        {
                            name: "dbName",
                            type: "string",
                            required: false,
                            deprecated: "This attribute has been deprecated and is non-functional.",
                        },
                        {
                            name: "lazy",
                            type: "boolean",
                            required: false,
                            description: "**Deprecated** — use queryLazy instead.\n\nIf lazy is true, Lucee streams.",
                            deprecated: "**Deprecated** — use queryLazy instead.",
                        },
                    ],
                }),
            ],
        });

        test("a deprecated function says so before its syntax", async () => {
            const text = await hoverText(deprecatedDocs, "<cfscript>list|Trim(x);</cfscript>");
            assert.ok(text?.startsWith("**Deprecated:** this function is deprecated, use instead ListCompact"), text);
        });

        test("a deprecated function's description isn't repeated under the deprecation", async () => {
            const text = await hoverText(deprecatedDocs, "<cfscript>list|Trim(x);</cfscript>");
            assert.strictEqual(text?.split("use instead ListCompact").length, 2, text);
        });

        test("a deprecation in the middle of the description, or across a line break, is shown once", async () => {
            const docs = docsOf({
                functions: [
                    entry("storeAddACL", {
                        description:
                            'Adds an ACL. This function operates identically to "S3AddACL", making it deprecated. More.',
                        deprecated: 'This function operates identically to "S3AddACL", making it deprecated.',
                    }),
                    entry("getTemplatePath", {
                        description: "This function is deprecated.\nUse the GetBaseTemplatePath() function instead.",
                        deprecated: "This function is deprecated. Use the GetBaseTemplatePath() function instead.",
                    }),
                ],
            });
            const store = await hoverText(docs, "<cfscript>store|AddACL(x);</cfscript>");
            assert.strictEqual(store?.match(/making it deprecated/g)?.length, 1, store);
            assert.ok(store?.includes("Adds an ACL. More."), store);
            const template = await hoverText(docs, "<cfscript>getTemplate|Path();</cfscript>");
            assert.strictEqual(template?.match(/GetBaseTemplatePath/g)?.length, 1, template);
        });

        test("the marker follows the name, even with a description of several paragraphs", async () => {
            const text = await hoverText(deprecatedDocs, '<cfque|ry name="q">');
            assert.ok(text?.includes("- `lazy` _(deprecated)_ (boolean, optional)"), text);
        });

        test("a notice that starts with Deprecated doesn't say it twice", async () => {
            const text = await hoverText(deprecatedDocs, '<cfquery la|zy="true">');
            assert.ok(text?.startsWith("**Deprecated** — use queryLazy instead."), text);
            assert.strictEqual(text?.match(/deprecated/gi)?.length, 1, text);
        });

        test("a deprecated attribute is marked in the tag's list", async () => {
            const text = await hoverText(deprecatedDocs, '<cfque|ry name="q">');
            assert.ok(/^- `dbName` _\(deprecated\)_ \(/m.test(text ?? ""), text);
            assert.ok(!/`name` .*_\(deprecated\)_/.test(text ?? ""), text);
        });

        test("an attribute hover on a deprecated attribute starts with the deprecation", async () => {
            const text = await hoverText(deprecatedDocs, '<cfquery db|Name="x">');
            assert.ok(
                text?.startsWith("**Deprecated:** This attribute has been deprecated and is non-functional."),
                text,
            );
        });

        test("a version warning stays first", async () => {
            const docs = docsOf({
                functions: [entry("listTrim", { since: "7.0.2.94", deprecated: "Deprecated: gone." })],
            });
            const text = await hoverText(docs, "<cfscript>list|Trim(x);</cfscript>", "6.2.1");
            assert.ok(text?.startsWith("Needs Lucee 7.0.2."), text);
            assert.ok(text?.includes("**Deprecated**: gone."), text);
        });
    });
});
