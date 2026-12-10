import * as vscode from "vscode";
import { type Declaration, declarationAfter, isDocBoxScript } from "./declarations";
import { docCommentSnippet, isArgumentDocumented } from "./docComment";
import { CFSCRIPT_LANGUAGE_ID } from "../languages";

/** Block tags offered after `@` in a doc comment. */
export const DOCBOX_TAGS = ["author", "deprecated", "doc.type", "param", "return", "see", "since", "throws", "version"];

/**
 * Completion in CFScript doc comments: the whole skeleton when a line is just `/**`, block tags and
 * argument names after `@`, and undocumented argument names after `@param`.
 */
export class DocBoxCompletionProvider implements vscode.CompletionItemProvider {
    public provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
    ): vscode.CompletionItem[] | undefined {
        const inScript =
            document.languageId === CFSCRIPT_LANGUAGE_ID ||
            isDocBoxScript(document.getText(), document.offsetAt(position));
        if (!inScript) {
            return undefined;
        }

        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        const skeleton = /^(\s*)\/\*\*$/.exec(linePrefix);
        if (skeleton) {
            return [this.skeletonItem(document, position, skeleton[1])];
        }

        const text = document.getText();
        const offset = document.offsetAt(position);
        const comment = this.docCommentAround(text, offset);
        if (!comment) {
            return undefined;
        }

        const decl = comment.end === -1 ? undefined : declarationAfter(text, comment.end);
        const args = decl?.arguments.map((a) => a.name) ?? [];
        const commentText = text.slice(comment.start, comment.end === -1 ? text.length : comment.end);

        const afterParam = /@param\s+([\w$]*)$/i.exec(linePrefix);
        if (afterParam) {
            const range = this.wordRange(position, afterParam[1].length);
            return args
                .filter((name) => !isArgumentDocumented(commentText, name))
                .map((name) => this.item(name, vscode.CompletionItemKind.Variable, range));
        }

        const afterAt = /^\s*\*?\s*@([\w$.]*)$/.exec(linePrefix);
        if (afterAt) {
            const range = this.wordRange(position, afterAt[1].length);
            return [
                ...DOCBOX_TAGS.map((tag) => this.item(tag, vscode.CompletionItemKind.Keyword, range)),
                ...args.map((name) => this.item(name, vscode.CompletionItemKind.Variable, range)),
            ];
        }

        return undefined;
    }

    private skeletonItem(document: vscode.TextDocument, position: vscode.Position, indent: string) {
        const start = new vscode.Position(position.line, indent.length);
        // The /** isn't closed yet, so the scanner would read the rest of the file as a comment: blank it.
        const text = document.getText();
        const offset = document.offsetAt(position);
        const blanked = text.slice(0, offset - 3) + "   " + text.slice(offset);
        const decl: Declaration | undefined = declarationAfter(blanked, offset);

        const item = new vscode.CompletionItem("/** */", vscode.CompletionItemKind.Snippet);
        item.detail = "DocBox comment";
        item.insertText = new vscode.SnippetString(docCommentSnippet(decl, indent));
        item.range = new vscode.Range(start, position);
        item.filterText = "/**";
        // The snippet already carries the line's indentation.
        item.keepWhitespace = true;
        return item;
    }

    /** The doc comment containing `offset`: its start, and the offset after its `*\/` (-1 if unclosed). */
    private docCommentAround(text: string, offset: number): { start: number; end: number } | undefined {
        const before = text.slice(0, offset);
        const start = before.lastIndexOf("/**");
        if (start === -1 || before.lastIndexOf("*/") > start || text.startsWith("/**/", start)) {
            return undefined;
        }

        const close = text.indexOf("*/", offset);
        return { start, end: close === -1 ? -1 : close + 2 };
    }

    private wordRange(position: vscode.Position, length: number): vscode.Range {
        return new vscode.Range(position.translate(0, -length), position);
    }

    private item(label: string, kind: vscode.CompletionItemKind, range: vscode.Range): vscode.CompletionItem {
        const item = new vscode.CompletionItem(label, kind);
        item.range = range;
        return item;
    }
}
