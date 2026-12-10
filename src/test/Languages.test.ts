import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { closeAllEditors, showCfml } from "./helpers";

/** The language VS Code picks for a file with this name. */
async function languageOf(fileName: string): Promise<string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfml-languages-"));
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, "");
    try {
        return (await vscode.workspace.openTextDocument(vscode.Uri.file(file))).languageId;
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// The file extensions Lucee runs: https://docs.lucee.org/recipes/file-extensions.html
suite("File extensions", () => {
    for (const name of ["page.cfm", "page.cfml", "Component.cfc"]) {
        test(`${name} is CFML`, async () => {
            assert.strictEqual(await languageOf(name), "cfml");
        });
    }

    test("a .cfs script-only template is CFScript", async () => {
        assert.strictEqual(await languageOf("job.cfs"), "cfscript");
    });

    test("Toggle Line Comment comments a .cfs line with //", async () => {
        const editor = await showCfml("x = |1;", "cfscript");
        await vscode.commands.executeCommand("editor.action.commentLine");
        assert.strictEqual(editor.document.getText(), "// x = 1;");
        await closeAllEditors();
    });
});
