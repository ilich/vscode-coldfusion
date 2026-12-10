"use strict";
import * as vscode from "vscode";
import { CFML_LANGUAGE_ID } from "../../languages";
import { ScriptContext } from "../../parser/ScriptContext";
import { ICommand } from "./ICommand";

const CFML_COMMENT: vscode.CharacterPair = ["<!---", "--->"];
const SCRIPT_COMMENT: vscode.CharacterPair = ["/*", "*/"];

/**
 * Toggles a comment in the comment style of where the cursor is: tag markup, script
 * (<cfscript>, <script> or a script-only component) or a query (<cfquery>).
 *
 * Without a selection it toggles a comment on the current line: // in script, -- in a query,
 * <!--- ---> around the line in markup. With a selection it toggles a block comment around
 * exactly the selected text: /* *\/ in script and queries, <!--- ---> in markup.
 *
 * The edit itself is done by VS Code's built-in comment commands, after setting the comment
 * tokens of the cfml language for the current context.
 */
export class ToggleCommentCommand implements ICommand {
    public execute(): Thenable<unknown> {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            return Promise.resolve();
        }

        return editor.selection.isEmpty ? toggleLineComment(editor) : toggleBlockComment(editor);
    }
}

function toggleLineComment(editor: vscode.TextEditor): Thenable<unknown> {
    const context = new ScriptContext(editor.document);
    const line = editor.document.lineAt(editor.selection.start.line);
    let position = line.range.end;

    // A line that opens <cfscript> or <script> belongs to the context before it, and one that
    // closes it to the context after it.
    if (/[\s\t]*<\/[c]?[f]?script>/gi.test(line.text)) {
        position = line.range.end;
    } else if (/[\s\t]*<[c]?[f]?script>/gi.test(line.text)) {
        position = line.range.start;
    }

    let comments: vscode.CommentRule;
    if (context.isCFQuery(position)) {
        comments = { lineComment: "--" };
    } else if (context.isScript(position)) {
        comments = { lineComment: "//" };
    } else {
        // Tag markup has no line comment. Without one, VS Code's Toggle Line Comment wraps
        // the line in a block comment and removes it again, as it does in HTML.
        comments = { blockComment: CFML_COMMENT };
    }

    vscode.languages.setLanguageConfiguration(CFML_LANGUAGE_ID, { comments });
    return vscode.commands.executeCommand("editor.action.commentLine");
}

function toggleBlockComment(editor: vscode.TextEditor): Thenable<unknown> {
    const context = new ScriptContext(editor.document);
    let position = editor.selection.start;

    // A selection that contains </cfscript> or </script> is judged by the context after it.
    const selectedText = editor.document.getText(editor.selection);
    if (/[\s\t]*<\/[c]?[f]?script>/gi.test(selectedText)) {
        position = editor.document.lineAt(position.line).range.end;
    }

    const inScript = context.isScript(position) || context.isCFQuery(position);
    const comments: vscode.CommentRule = { blockComment: inScript ? SCRIPT_COMMENT : CFML_COMMENT };

    vscode.languages.setLanguageConfiguration(CFML_LANGUAGE_ID, { comments });
    return vscode.commands.executeCommand("editor.action.blockComment");
}
