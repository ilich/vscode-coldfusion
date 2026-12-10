"use strict";
import * as vscode from "vscode";
import { CfmlSnippetsDataSource, ISnippet } from "../../data/CfmlSnippetsDataSource";
import { CFSCRIPT_LANGUAGE_ID } from "../../languages";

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

        return completions;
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
