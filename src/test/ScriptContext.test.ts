import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { ScriptContext } from "../parser/ScriptContext";
import { openCfml } from "./helpers";

const CFML_FILE = path.join(__dirname, "../../resources/test/ScriptContext/cfml_test.cfc");
const CFML_SCRIPT = path.join(__dirname, "../../resources/test/ScriptContext/cfscript_test.cfc");

suite("ScriptContext Tests", () => {
    test("CFC with CFML", async () => {
        const document = await vscode.workspace.openTextDocument(CFML_FILE);
        const context = new ScriptContext(document);
        const position = new vscode.Position(24, 11);
        const isCFQuery = context.isCFQuery(position);
        const isCFScript = context.isScript(position);
        assert.strictEqual(isCFQuery, false);
        assert.strictEqual(isCFScript, false);
    });

    test("CFC with CFScript", async () => {
        const document = await vscode.workspace.openTextDocument(CFML_SCRIPT);
        const context = new ScriptContext(document);
        const position = new vscode.Position(11, 11);
        const isCFQuery = context.isCFQuery(position);
        const isCFScript = context.isScript(position);
        assert.strictEqual(isCFQuery, false);
        assert.strictEqual(isCFScript, true);
    });

    test("CFScript in CFML", async () => {
        const document = await vscode.workspace.openTextDocument(CFML_FILE);
        const context = new ScriptContext(document);
        const position = new vscode.Position(18, 18);
        const isCFQuery = context.isCFQuery(position);
        const isCFScript = context.isScript(position);
        assert.strictEqual(isCFQuery, false);
        assert.strictEqual(isCFScript, true);
    });

    test("CFQuery in CFML", async () => {
        const document = await vscode.workspace.openTextDocument(CFML_FILE);
        const context = new ScriptContext(document);
        const position = new vscode.Position(28, 21);
        const isCFQuery = context.isCFQuery(position);
        const isCFScript = context.isScript(position);
        assert.strictEqual(isCFQuery, true);
        assert.strictEqual(isCFScript, false);
    });
});

suite("ScriptContext (inline documents)", () => {
    async function contextAt(content: string) {
        const { document, position } = await openCfml(content);
        const context = new ScriptContext(document);
        return { isScript: context.isScript(position), isCFQuery: context.isCFQuery(position) };
    }

    test("plain markup is neither script nor query", async () => {
        assert.deepStrictEqual(await contextAt("<cfset x = 1>\n<p>|</p>"), { isScript: false, isCFQuery: false });
    });

    test("a file without any <cf tag is treated as script", async () => {
        assert.deepStrictEqual(await contextAt("component {\n    var x = |1;\n}"), {
            isScript: true,
            isCFQuery: false,
        });
    });

    test("inside <cfscript>", async () => {
        assert.strictEqual(
            (await contextAt("<cfoutput></cfoutput>\n<cfscript>\n    x = |1;\n</cfscript>")).isScript,
            true,
        );
    });

    test("after </cfscript> is markup again", async () => {
        assert.strictEqual((await contextAt("<cfscript>\n    x = 1;\n</cfscript>\n<p>|</p>")).isScript, false);
    });

    test("inside a JavaScript <script> block in a CFML page", async () => {
        assert.strictEqual(
            (await contextAt('<cfset x = 1>\n<script type="text/javascript">\n    var y = |2;\n</script>')).isScript,
            true,
        );
    });

    test("after </script> is markup again", async () => {
        assert.strictEqual((await contextAt("<cfset x = 1>\n<script>var y;</script>\n<p>|</p>")).isScript, false);
    });

    test("inside <cfquery>", async () => {
        assert.deepStrictEqual(await contextAt('<cfquery name="q">\n    SELECT |1\n</cfquery>'), {
            isScript: false,
            isCFQuery: true,
        });
    });

    test("tag matching is case-insensitive", async () => {
        assert.strictEqual((await contextAt("<CFQUERY name='q'>\n    SELECT |1\n</CFQUERY>")).isCFQuery, true);
        assert.strictEqual((await contextAt("<CFQUERY name='q'>SELECT 1</CFQUERY>\n|")).isCFQuery, false);
    });

    test("a second block after a closed one is detected", async () => {
        const content = "<cfscript>a = 1;</cfscript>\n<p></p>\n<cfscript>\n    b = |2;\n</cfscript>";
        assert.strictEqual((await contextAt(content)).isScript, true);
    });

    test("can be queried repeatedly with the same instance", async () => {
        const { document } = await openCfml("<cfquery name='q'>\nSELECT 1\n</cfquery>\n<p></p>");
        const context = new ScriptContext(document);
        const inside = new vscode.Position(1, 3);
        const outside = new vscode.Position(3, 1);
        assert.strictEqual(context.isCFQuery(inside), true);
        assert.strictEqual(context.isCFQuery(outside), false);
        assert.strictEqual(context.isCFQuery(inside), true);
    });
});
