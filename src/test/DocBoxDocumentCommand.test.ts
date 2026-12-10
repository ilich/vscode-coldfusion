import * as assert from "assert";
import * as vscode from "vscode";
import { addDocBoxDocumentation } from "../docbox/documentCommand";
import { showCfml } from "./helpers";

async function run(content: string, language?: string) {
    const editor = await showCfml(content, language);
    const result = await addDocBoxDocumentation(editor);
    return { editor, result, text: editor.document.getText() };
}

suite("DocBox: Add DocBox Documentation", () => {
    teardown(() => vscode.commands.executeCommand("workbench.action.closeAllEditors"));

    test("inserts a skeleton above the script function containing the cursor, at its indentation", async () => {
        const { result, text } = await run("component {\n    numeric function add(a) {\n        return |a;\n    }\n}");
        assert.strictEqual(result, "inserted");
        assert.strictEqual(
            text,
            "component {\n" +
                "    /**\n" +
                "     * Description\n" +
                "     *\n" +
                "     * @param a Description\n" +
                "     * @return Description\n" +
                "     */\n" +
                "    numeric function add(a) {\n" +
                "        return a;\n" +
                "    }\n" +
                "}",
        );
    });

    test("adds only the missing lines to an existing comment, before its */", async () => {
        const { result, text } = await run("/**\n * Adds\n * @param a first\n */\nnumeric function add(a, b) {|}");
        assert.strictEqual(result, "inserted");
        assert.strictEqual(
            text,
            "/**\n * Adds\n * @param a first\n * @param b Description\n * @return Description\n */\nnumeric function add(a, b) {}",
        );
    });

    test("adds missing lines to a one-line comment without changing its text", async () => {
        const { text } = await run("/** Adds */\nvoid function add(a) {|}");
        assert.strictEqual(text, "/** Adds\n * @param a Description\n */\nvoid function add(a) {}");
    });

    test("documents a function in a .cfs script-only template", async () => {
        const { result, text } = await run("x = 1;\nvoid function log(msg) {|}", "cfscript");
        assert.strictEqual(result, "inserted");
        assert.strictEqual(
            text,
            "x = 1;\n/**\n * Description\n *\n * @param msg Description\n */\nvoid function log(msg) {}",
        );
    });

    test("a fully documented function is left alone", async () => {
        const source = "/**\n * Adds\n * @a first\n * @return sum\n */\nnumeric function add(a) {}";
        const editor = await showCfml(source.replace("{}", "{|}"));
        assert.strictEqual(await addDocBoxDocumentation(editor), "already-documented");
        assert.strictEqual(editor.document.getText(), source);
    });

    test("adds missing hints to a tag function and its arguments, with the cursor in the first", async () => {
        const { editor, result, text } = await run(
            '<cffunction name="save">\n<cfargument name="id">\n<cfargument name="note" hint="kept">\n|</cffunction>',
        );
        assert.strictEqual(result, "inserted");
        assert.strictEqual(
            text,
            '<cffunction name="save" hint="">\n<cfargument name="id" hint="">\n<cfargument name="note" hint="kept">\n</cffunction>',
        );
        const cursor = editor.document.positionAt(text.indexOf('hint="') + 'hint="'.length);
        assert.ok(editor.selection.isEmpty);
        assert.ok(editor.selection.active.isEqual(cursor));
    });

    test("adds a hint to a self-closing tag before its />", async () => {
        const { text } = await run('<cfset x = 1>\n|<cfproperty name="x" />');
        assert.strictEqual(text, '<cfset x = 1>\n<cfproperty name="x" hint="" />');
    });

    test("tags that all have hints are already documented", async () => {
        const source = '<cffunction name="f" hint="F">\n<cfargument name="a" hint="A">\n</cffunction>';
        const editor = await showCfml(source.replace("</cffunction>", "|</cffunction>"));
        assert.strictEqual(await addDocBoxDocumentation(editor), "already-documented");
        assert.strictEqual(editor.document.getText(), source);
    });

    test("a script component with <cf in a string is documented as script", async () => {
        const { result, text } = await run('component {\n    x = "<cfoutput>";\n    void function f() {|}\n}');
        assert.strictEqual(result, "inserted");
        assert.ok(text.includes("    /**\n     * Description\n     */\n    void function f()"), text);
    });

    test("markup with nothing to document is reported and left alone", async () => {
        const { result, text } = await run("<cfset x = 1>\n<div>|</div>");
        assert.strictEqual(result, "nothing-found");
        assert.strictEqual(text, "<cfset x = 1>\n<div></div>");
    });
});
