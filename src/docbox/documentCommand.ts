import * as vscode from "vscode";
import { type Declaration, declarationAt, isDocBoxScript } from "./declarations";
import { docCommentSnippet, missingDocLines } from "./docComment";
import { CFSCRIPT_LANGUAGE_ID } from "../languages";

export type DocumentResult = "inserted" | "nothing-found" | "already-documented";

const SNIPPET_OPTIONS = { undoStopBefore: true, undoStopAfter: true, keepWhitespace: true };

function indentOf(document: vscode.TextDocument, offset: number): string {
    return /^\s*/.exec(document.lineAt(document.positionAt(offset).line).text)?.[0] ?? "";
}

/** Inserts a skeleton above a script declaration, or the missing tag lines into its comment. */
async function documentScript(editor: vscode.TextEditor, decl: Declaration): Promise<DocumentResult> {
    const document = editor.document;
    const comment = decl.docComment;
    if (!comment) {
        const indent = indentOf(document, decl.start);
        const line = document.positionAt(decl.start).line;
        const snippet = indent + docCommentSnippet(decl, indent) + "\n";
        await editor.insertSnippet(new vscode.SnippetString(snippet), new vscode.Position(line, 0), SNIPPET_OPTIONS);
        return "inserted";
    }

    const missing = missingDocLines(decl);
    if (missing.length === 0) {
        return "already-documented";
    }

    const indent = indentOf(document, comment.start);
    const close = comment.end - 2; // offset of */
    const closeLine = document.lineAt(document.positionAt(close).line);
    const added = missing.map((line) => `${indent} * ${line}\n`).join("");
    if (closeLine.text.slice(0, document.positionAt(close).character).trim() === "") {
        // */ on its own line: add the lines above it.
        await editor.insertSnippet(new vscode.SnippetString(added), closeLine.range.start, SNIPPET_OPTIONS);
    } else {
        // One-line comment, or text before */: break the line, replacing only the spaces before */.
        const textEnd = document.getText().slice(0, close).trimEnd().length;
        const range = new vscode.Range(document.positionAt(textEnd), document.positionAt(close));
        await editor.insertSnippet(new vscode.SnippetString(`\n${added}${indent} `), range, SNIPPET_OPTIONS);
    }

    return "inserted";
}

/** Adds ` hint=""` to a tag declaration and its arguments where it's missing. */
async function documentTag(editor: vscode.TextEditor, decl: Declaration): Promise<DocumentResult> {
    const offsets = [decl.hintOffset, ...decl.arguments.map((a) => a.hintOffset)]
        .filter((o): o is number => o !== undefined)
        .sort((a, b) => a - b);
    if (offsets.length === 0) {
        return "already-documented";
    }

    const document = editor.document;
    const edit = new vscode.WorkspaceEdit();
    for (const offset of offsets) {
        edit.insert(document.uri, document.positionAt(offset), ' hint=""');
    }

    await vscode.workspace.applyEdit(edit);
    // The first insertion has nothing before it that moved, so its offset is unchanged.
    const cursor = document.positionAt(offsets[0] + ' hint="'.length);
    editor.selection = new vscode.Selection(cursor, cursor);
    editor.revealRange(new vscode.Range(cursor, cursor));
    return "inserted";
}

/** Documents the declaration at the cursor: see declarationAt for which one. */
export async function addDocBoxDocumentation(editor: vscode.TextEditor): Promise<DocumentResult> {
    const document = editor.document;
    const position = editor.selection.active;
    const text = document.getText();
    const offset = document.offsetAt(position);
    const inScript = document.languageId === CFSCRIPT_LANGUAGE_ID || isDocBoxScript(text, offset);
    const decl = declarationAt(text, offset, inScript);
    if (!decl) {
        return "nothing-found";
    }

    return decl.syntax === "script" ? documentScript(editor, decl) : documentTag(editor, decl);
}

/** The `cfml.docbox.document` command. */
export async function addDocBoxDocumentationCommand(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        return;
    }

    const result = await addDocBoxDocumentation(editor);
    if (result === "nothing-found") {
        void vscode.window.showInformationMessage("No function, component or property found here.");
    } else if (result === "already-documented") {
        void vscode.window.showInformationMessage("Everything here is already documented.");
    }
}
