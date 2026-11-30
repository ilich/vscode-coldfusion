import * as assert from "assert";
import * as vscode from "vscode";
import { closeAllEditors, showCfml } from "./helpers";

async function run(command: string, content: string): Promise<string> {
    const editor = await showCfml(content);
    await vscode.commands.executeCommand(command);
    return editor.document.getText();
}

const toggle = (content: string) => run("cfml.toggleComment", content);

suite("Comment command", () => {
    suiteSetup(async () => {
        const extension = vscode.extensions.getExtension("ilich8086.coldfusion");
        assert.ok(extension, "extension is installed in the test host");
        await extension.activate();
    });

    teardown(closeAllEditors);

    test("only the toggle comment command is registered", async () => {
        const commands = await vscode.commands.getCommands(true);
        assert.ok(commands.includes("cfml.toggleComment"));
        assert.ok(!commands.includes("cfml.toggleLineComment"));
        assert.ok(!commands.includes("cfml.toggleBlockComment"));
    });

    suite("without a selection, toggles the current line", () => {
        test("wraps a markup line in a CFML comment", async () => {
            assert.strictEqual(await toggle("<cfset x = 1>\n<p>He|llo</p>"), "<cfset x = 1>\n<!--- <p>Hello</p> --->");
        });

        test("removes a CFML comment from a markup line", async () => {
            assert.strictEqual(await toggle("<cfset x = 1>\n<!--- <p>He|llo</p> --->"), "<cfset x = 1>\n<p>Hello</p>");
        });

        test("uses // inside <cfscript>", async () => {
            const result = await toggle("<cfscript>\nx = |1;\n</cfscript>");
            assert.strictEqual(result, "<cfscript>\n// x = 1;\n</cfscript>");
        });

        test("uses // in a script-only component", async () => {
            assert.strictEqual(await toggle("component {\nvar x = |1;\n}"), "component {\n// var x = 1;\n}");
        });

        test("uses // inside a JavaScript <script> block", async () => {
            const result = await toggle("<cfset x = 1>\n<script>\nvar y = |2;\n</script>");
            assert.strictEqual(result, "<cfset x = 1>\n<script>\n// var y = 2;\n</script>");
        });

        test("uses -- inside <cfquery>", async () => {
            const result = await toggle('<cfquery name="q">\nSELECT |1\n</cfquery>');
            assert.strictEqual(result, '<cfquery name="q">\n-- SELECT 1\n</cfquery>');
        });

        test("removes a // comment inside <cfscript>", async () => {
            const result = await toggle("<cfscript>\n// x = |1;\n</cfscript>");
            assert.strictEqual(result, "<cfscript>\nx = 1;\n</cfscript>");
        });
    });

    suite("with a selection, toggles a comment around exactly the selection", () => {
        test("uses <!--- ---> for markup", async () => {
            assert.strictEqual(await toggle("<cfset x = 1>\n|<p>Hi</p>|"), "<cfset x = 1>\n<!--- <p>Hi</p> --->");
        });

        test("comments part of a markup line", async () => {
            assert.strictEqual(
                await toggle("<cfset x = 1>\n<p>Hi |<b>there</b>|</p>"),
                "<cfset x = 1>\n<p>Hi <!--- <b>there</b> ---></p>",
            );
        });

        test("removes a <!--- ---> comment in markup", async () => {
            assert.strictEqual(await toggle("<cfset x = 1>\n|<!--- <p>Hi</p> --->|"), "<cfset x = 1>\n<p>Hi</p>");
        });

        test("uses /* */ inside <cfscript>", async () => {
            const result = await toggle("<cfscript>\n|x = 1;|\n</cfscript>");
            assert.strictEqual(result, "<cfscript>\n/* x = 1; */\n</cfscript>");
        });

        test("comments part of a line inside <cfscript>", async () => {
            const result = await toggle("<cfscript>\nx = |a + b| + c;\n</cfscript>");
            assert.strictEqual(result, "<cfscript>\nx = /* a + b */ + c;\n</cfscript>");
        });

        test("removes a /* */ comment inside <cfscript>", async () => {
            const result = await toggle("<cfscript>\n|/* x = 1; */|\n</cfscript>");
            assert.strictEqual(result, "<cfscript>\nx = 1;\n</cfscript>");
        });

        test("comments several lines inside <cfscript> as one block", async () => {
            const result = await toggle("<cfscript>\n|x = 1;\ny = 2;|\n</cfscript>");
            assert.strictEqual(result, "<cfscript>\n/* x = 1;\ny = 2; */\n</cfscript>");
        });

        test("uses /* */ inside <cfquery>", async () => {
            const result = await toggle('<cfquery name="q">\n|SELECT 1|\n</cfquery>');
            assert.strictEqual(result, '<cfquery name="q">\n/* SELECT 1 */\n</cfquery>');
        });
    });

    test("does nothing without an active editor", async () => {
        await closeAllEditors();
        await vscode.commands.executeCommand("cfml.toggleComment");
    });
});
