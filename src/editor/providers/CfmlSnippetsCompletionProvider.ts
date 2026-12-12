"use strict";
import * as vscode from "vscode";
import { CfmlSnippetsDataSource, ISnippet } from "../../data/CfmlSnippetsDataSource";
import { CFSCRIPT_LANGUAGE_ID } from "../../languages";

/** Identifiers for word-based suggestions: CFML variable and function names. Number-only words are not matched. */
const WORD_PATTERN = /[A-Za-z_$][\w$]*/g;

export class CfmlSnippetsCompletionProvider implements vscode.CompletionItemProvider {
    private dataSource = new CfmlSnippetsDataSource();

    public async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
    ): Promise<vscode.CompletionItem[]> {
        const cfml = await this.dataSource.getSnippets();
        const completions: vscode.CompletionItem[] = [];

        if (cfml.functions !== null) {
            for (const snippet of cfml.functions) {
                completions.push(this.snippet2CompletionItem(snippet));
            }
        }

        // .cfs files are script only: tags would be a syntax error there.
        if (cfml.tags !== null && document.languageId !== CFSCRIPT_LANGUAGE_ID) {
            for (const snippet of cfml.tags) {
                completions.push(this.snippet2CompletionItem(snippet, true, document, position));
            }
        }

        // https://github.com/ilich/vscode-coldfusion/issues/46
        // VS Code offers word-based suggestions only when no provider returns anything, and this provider always
        // does. So add the words ourselves, following the user's `editor.wordBasedSuggestions` setting.
        const labels = new Set(completions.map((item) => (item.label as string).toLowerCase()));
        for (const word of this.documentWords(document, position)) {
            if (!labels.has(word.toLowerCase())) {
                completions.push(new vscode.CompletionItem(word, vscode.CompletionItemKind.Text));
            }
        }

        return completions;
    }

    private documentWords(document: vscode.TextDocument, position: vscode.Position): Set<string> {
        const words = new Set<string>();
        const mode = vscode.workspace
            .getConfiguration("editor", { uri: document.uri, languageId: document.languageId })
            .get<string | boolean>("wordBasedSuggestions", "matchingDocuments");
        if (mode === "off" || mode === false) {
            return words;
        }

        let documents: readonly vscode.TextDocument[] = [document];
        if (mode === "allDocuments") {
            documents = vscode.workspace.textDocuments;
        } else if (mode === "matchingDocuments") {
            documents = vscode.workspace.textDocuments.filter((d) => d.languageId === document.languageId);
        }

        for (const doc of documents) {
            for (const match of doc.getText().matchAll(WORD_PATTERN)) {
                words.add(match[0]);
            }
        }

        // Like VS Code's own word suggestions, skip the word being typed.
        const currentRange = document.getWordRangeAtPosition(position, new RegExp(WORD_PATTERN.source));
        if (currentRange) {
            words.delete(document.getText(currentRange));
        }

        return words;
    }

    private snippet2CompletionItem(
        snippet: ISnippet,
        isTag: boolean = false,
        document?: vscode.TextDocument,
        position?: vscode.Position,
    ) {
        const prefix = snippet.prefix;
        const item = new vscode.CompletionItem(prefix, vscode.CompletionItemKind.Snippet);
        item.documentation = new vscode.MarkdownString(snippet.documentation);

        // https://github.com/ilich/vscode-coldfusion/issues/32
        let isSnippetSet = false;
        if (isTag && document && position) {
            const currentWord = document.getWordRangeAtPosition(position);
            if (currentWord && currentWord.start.character > 0) {
                const chBeforeRange = new vscode.Range(
                    currentWord.start.line,
                    currentWord.start.character - 1,
                    currentWord.start.line,
                    currentWord.start.character,
                );
                const chBefore = document.getText(chBeforeRange);
                if (chBefore === "<") {
                    item.insertText = new vscode.SnippetString(snippet.body.substr(1));
                    isSnippetSet = true;
                }
            }
        }

        if (!isSnippetSet) {
            item.insertText = new vscode.SnippetString(snippet.body);
        }

        return item;
    }
}
