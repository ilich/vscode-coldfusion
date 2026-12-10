import * as vscode from "vscode";

export const CURSOR = "|";

/**
 * Opens an untitled CFML document (or another `language`, such as `cfscript` for a .cfs file). If `content`
 * contains the `|` cursor marker, the marker is removed and its location is returned as `position`.
 */
export async function openCfml(
    content: string,
    language = "cfml",
): Promise<{ document: vscode.TextDocument; position: vscode.Position }> {
    const offset = content.indexOf(CURSOR);
    const text = offset === -1 ? content : content.slice(0, offset) + content.slice(offset + 1);
    const document = await vscode.workspace.openTextDocument({ language, content: text });
    const position = document.positionAt(offset === -1 ? text.length : offset);
    return { document, position };
}

/** Opens a CFML document (or another `language`) in an editor with the selection set to the `|` marker (or between two markers). */
export async function showCfml(content: string, language = "cfml"): Promise<vscode.TextEditor> {
    const first = content.indexOf(CURSOR);
    const second = content.indexOf(CURSOR, first + 1);
    let text = content;
    if (second !== -1) {
        text = content.slice(0, first) + content.slice(first + 1, second) + content.slice(second + 1);
    } else if (first !== -1) {
        text = content.slice(0, first) + content.slice(first + 1);
    }

    const document = await vscode.workspace.openTextDocument({ language, content: text });
    const editor = await vscode.window.showTextDocument(document);
    await waitForActiveEditor(document);
    const start = document.positionAt(Math.max(first, 0));
    const end = second === -1 ? start : document.positionAt(second - 1);
    editor.selection = new vscode.Selection(start, end);
    return editor;
}

/**
 * Our comment commands read `window.activeTextEditor`, but the built-in `editor.action.commentLine` /
 * `blockComment` they delegate to act on the *focused* code editor. Startup UI such as the Chat input
 * (itself a code editor) can hold focus while our document is still reported as active, and the
 * built-in command then comments the wrong widget. So make our document active and give the editor
 * group keyboard focus, failing loudly if that doesn't happen.
 */
async function waitForActiveEditor(document: vscode.TextDocument, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (vscode.window.activeTextEditor?.document !== document) {
        if (Date.now() > deadline) {
            const active = vscode.window.activeTextEditor?.document.uri.toString() ?? "none";
            throw new Error(`Test document did not become the active editor (active: ${active})`);
        }

        await vscode.window.showTextDocument(document);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
}

export async function closeAllEditors(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}
