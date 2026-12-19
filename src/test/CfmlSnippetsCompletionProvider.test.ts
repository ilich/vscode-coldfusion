import * as assert from "assert";
import * as vscode from "vscode";
import type { DocEntry } from "../docs/docsFile";
import { LuceeDocs } from "../docs/LuceeDocs";
import { CfmlSnippetsCompletionProvider } from "../editor/providers/CfmlSnippetsCompletionProvider";
import { openCfml } from "./helpers";

async function completionsAt(content: string, language?: string) {
    const { document, position } = await openCfml(content, language);
    return new CfmlSnippetsCompletionProvider().provideCompletionItems(document, position);
}

function insertText(item: vscode.CompletionItem | undefined): string | undefined {
    const text = item?.insertText;
    return text instanceof vscode.SnippetString ? text.value : text;
}

suite("CfmlSnippetsCompletionProvider", () => {
    test("returns function and tag snippets as Snippet items with documentation", async () => {
        const items = (await completionsAt("|")).filter((i) => i.kind === vscode.CompletionItemKind.Snippet);
        assert.ok(items.length > 0);
        for (const item of items) {
            assert.strictEqual(item.kind, vscode.CompletionItemKind.Snippet);
            assert.ok(item.documentation instanceof vscode.MarkdownString);
            assert.ok(item.insertText instanceof vscode.SnippetString);
        }

        const labels = items.map((i) => i.label);
        assert.ok(labels.includes("abs"));
        assert.ok(labels.includes("cfoutput"));
        assert.ok(labels.includes("cfif/cfelse"));
    });

    test("a .cfs script-only template gets function snippets but no tag snippets", async () => {
        const labels = (await completionsAt("x = ab|", "cfscript")).map((i) => i.label);
        assert.ok(labels.includes("abs"));
        assert.ok(!labels.includes("cfoutput"));
        assert.ok(!labels.includes("cfif/cfelse"));
    });

    test("function snippets are inserted as-is", async () => {
        const items = await completionsAt("<cfset x = ab|>");
        assert.strictEqual(insertText(items.find((i) => i.label === "abs")), "abs(${1:number})");
    });

    test("tag snippets include '<' when the user has not typed it", async () => {
        const items = await completionsAt("cfout|");
        assert.strictEqual(insertText(items.find((i) => i.label === "cfoutput")), "<cfoutput>\n</cfoutput>");
    });

    test("tag snippets drop the leading '<' when the user already typed it (issue #32)", async () => {
        const items = await completionsAt("<p></p>\n<cfout|");
        assert.strictEqual(insertText(items.find((i) => i.label === "cfoutput")), "cfoutput>\n</cfoutput>");
        assert.strictEqual(
            insertText(items.find((i) => i.label === "cfif/cfelse")),
            "cfif ${1:expression}>\n<cfelse>\n</cfif>",
        );
    });

    test("the '<' check works at the start of a line", async () => {
        const items = await completionsAt("<cfse|");
        assert.ok(insertText(items.find((i) => i.label === "cfset"))?.startsWith("cfset "));
    });

    suite("word-based suggestions (issue #46)", () => {
        const setting = () => vscode.workspace.getConfiguration("editor");

        teardown(async () => {
            await setting().update("wordBasedSuggestions", undefined, vscode.ConfigurationTarget.Global);
        });

        async function words(content: string, language?: string): Promise<string[]> {
            return (await completionsAt(content, language))
                .filter((i) => i.kind === vscode.CompletionItemKind.Text)
                .map((i) => i.label as string);
        }

        test("suggests the document's words alongside the snippets", async () => {
            const items = await completionsAt('<cfset customerName = "x">\n<cfoutput>#cust|#</cfoutput>');
            const text = items.filter((i) => i.kind === vscode.CompletionItemKind.Text).map((i) => i.label);
            assert.ok(text.includes("customerName"));
            assert.ok(items.some((i) => i.label === "abs"));
        });

        test("skips the word being typed and number-only words", async () => {
            const labels = await words("x = 12345 + uniqueWordTyped|");
            assert.ok(!labels.includes("uniqueWordTyped"));
            assert.ok(!labels.includes("12345"));
        });

        test("does not duplicate words that are already snippets", async () => {
            const labels = await words("<cfoutput>#abs(1)#</cfoutput>\n|");
            assert.ok(!labels.some((l) => l.toLowerCase() === "abs" || l.toLowerCase() === "cfoutput"));
        });

        test("currentDocument only uses the document being edited", async () => {
            await setting().update("wordBasedSuggestions", "currentDocument", vscode.ConfigurationTarget.Global);
            await openCfml("otherDocumentOnlyWord = 1");
            const labels = await words("thisDocumentWord = 1\n|");
            assert.ok(labels.includes("thisDocumentWord"));
            assert.ok(!labels.includes("otherDocumentOnlyWord"));
        });

        test("matchingDocuments uses open documents of the same language", async () => {
            await setting().update("wordBasedSuggestions", "matchingDocuments", vscode.ConfigurationTarget.Global);
            await openCfml("sameLanguageWord = 1");
            await openCfml("otherLanguageWord = 1", "plaintext");
            const labels = await words("|");
            assert.ok(labels.includes("sameLanguageWord"));
            assert.ok(!labels.includes("otherLanguageWord"));
        });

        test("'off' turns word suggestions off", async () => {
            await setting().update("wordBasedSuggestions", "off", vscode.ConfigurationTarget.Global);
            assert.deepStrictEqual(await words("someWord = 1\n|"), []);
        });
    });

    suite("target Lucee version", () => {
        function entry(name: string, since?: string): DocEntry {
            return { name, syntax: name, description: "", params: [], url: "https://docs.lucee.org/", since };
        }

        const testDocs = new LuceeDocs({
            functions: [entry("arrayAppend", "7.0.2.94"), entry("len")],
            tags: [entry("cfquery", "7.0.0.1")],
        });

        async function itemsFor(
            content: string,
            target: string | undefined,
            loadDocs: () => Promise<LuceeDocs | undefined> = async () => testDocs,
        ): Promise<vscode.CompletionItem[]> {
            const { document, position } = await openCfml(content);
            const provider = new CfmlSnippetsCompletionProvider(loadDocs, () => target);
            return provider.provideCompletionItems(document, position);
        }

        function labelText(item: vscode.CompletionItem): string {
            return typeof item.label === "string" ? item.label : item.label.label;
        }

        function find(items: vscode.CompletionItem[], name: string): vscode.CompletionItem {
            const item = items.find((i) => labelText(i) === name);
            assert.ok(item, `no completion for ${name}`);
            return item;
        }

        function documentation(item: vscode.CompletionItem): string {
            return item.documentation instanceof vscode.MarkdownString ? item.documentation.value : "";
        }

        test("a function newer than the target is marked, sorted after and warned", async () => {
            const items = await itemsFor("<cfset x = a|>", "6.2.1");
            const arrayAppend = find(items, "arrayAppend");
            assert.deepStrictEqual(arrayAppend.label, { label: "arrayAppend", description: "needs Lucee 7.0.2" });
            assert.ok(
                documentation(arrayAppend).startsWith(
                    "Needs Lucee 7.0.2. This project uses Lucee 6.2.1 (server.json).",
                ),
                documentation(arrayAppend),
            );
        });

        // VS Code compares sortText only when both items have one, falls back to the label otherwise, and drops a
        // sortText equal to the label. So every item needs its own sortText for the marked ones to sort lower.
        test("a newer snippet sorts after its usable neighbours", async () => {
            const items = await itemsFor("<cfset arrayFoo = 1>\n<cfset x = arr|>", "6.2.1");
            for (const item of items) {
                assert.ok(item.sortText && item.sortText !== labelText(item), `${labelText(item)}: ${item.sortText}`);
            }
            const sort = (name: string) => find(items, name).sortText!;
            assert.ok(sort("arrayEach") < sort("arrayAppend"));
            assert.ok(sort("arrayFoo") < sort("arrayAppend"));
        });

        test("a newer tag is marked too", async () => {
            const items = await itemsFor("cfq|", "6.2.1");
            assert.deepStrictEqual(find(items, "cfquery").label, {
                label: "cfquery",
                description: "needs Lucee 7.0.0",
            });
        });

        test("nothing is marked for latest Lucee or a newer target", async () => {
            for (const target of [undefined, "7.1"]) {
                const items = await itemsFor("cfq|", target);
                assert.strictEqual(find(items, "arrayAppend").label, "arrayAppend");
                assert.strictEqual(find(items, "cfquery").label, "cfquery");
            }
        });

        test("multi-tag snippets are never marked", async () => {
            const items = await itemsFor("cfif|", "5.0");
            assert.strictEqual(find(items, "cfif/cfelse").label, "cfif/cfelse");
        });

        test("snippets are unmarked when the docs loader fails", async () => {
            const items = await itemsFor("cfq|", "6.2.1", async () => {
                throw new Error("broken docs");
            });
            assert.strictEqual(find(items, "arrayAppend").label, "arrayAppend");
        });

        test("the docs aren't loaded without a target version", async () => {
            let loads = 0;
            await itemsFor("cfq|", undefined, async () => {
                loads++;
                return testDocs;
            });
            assert.strictEqual(loads, 0);
        });

        test("snippets are unmarked when the docs don't load", async () => {
            const items = await itemsFor("cfq|", "6.2.1", async () => undefined);
            assert.strictEqual(find(items, "arrayAppend").label, "arrayAppend");
        });

        test("a marked snippet name still suppresses the same word", async () => {
            const items = await itemsFor("<cfset arrayAppend(a, 1)>\n<cfset x = |>", "6.2.1");
            assert.strictEqual(items.filter((i) => labelText(i) === "arrayAppend").length, 1);
        });
    });
});
