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
        const items = await completionsAt("|");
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
});
