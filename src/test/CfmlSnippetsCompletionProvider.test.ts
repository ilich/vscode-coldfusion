import * as assert from "assert";
import * as vscode from "vscode";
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
});
