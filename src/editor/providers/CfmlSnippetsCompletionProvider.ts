"use strict";
import * as vscode from "vscode";
import { CfmlSnippetsDataSource, ISnippet } from "../../data/CfmlSnippetsDataSource";
import { neededVersion, versionWarning } from "../../docs/hoverMarkdown";
import type { LuceeDocs } from "../../docs/LuceeDocs";
import { CFSCRIPT_LANGUAGE_ID } from "../../languages";

/** Identifiers for word-based suggestions: CFML variable and function names. Number-only words are not matched. */
const WORD_PATTERN = /[A-Za-z_$][\w$]*/g;

/**
 * Sort keys. VS Code compares sortText only when both items have one, falls back to the label otherwise, and drops
 * a sortText equal to the label. So every item gets a key that differs from its label, and snippets newer than the
 * project's Lucee version get a later one.
 */
const SORT_USABLE = "1";
const SORT_NEWER = "2";

function labelText(item: vscode.CompletionItem): string {
    return typeof item.label === "string" ? item.label : item.label.label;
}

export class CfmlSnippetsCompletionProvider implements vscode.CompletionItemProvider {
    private dataSource = new CfmlSnippetsDataSource();

    /**
     * docs: the Lucee docs, for the version each function and tag was introduced in.
     * target: the document's target Lucee version (server.json), undefined for latest.
     */
    constructor(
        private readonly docs: () => Promise<LuceeDocs | undefined> = async () => undefined,
        private readonly target: (document: vscode.TextDocument) => string | undefined = () => undefined,
    ) {}

    public async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
    ): Promise<vscode.CompletionItem[]> {
        const cfml = await this.dataSource.getSnippets();
        const target = this.target(document);
        // Without a target version nothing is marked, so the docs file isn't needed.
        const docs = target === undefined ? undefined : await this.docs().catch(() => undefined);
        const completions: vscode.CompletionItem[] = [];

        if (cfml.functions !== null) {
            for (const snippet of cfml.functions) {
                const item = this.snippet2CompletionItem(snippet);
                this.markIfNewer(item, snippet.prefix, docs?.function(snippet.prefix)?.since, target);
                completions.push(item);
            }
        }

        // .cfs files are script only: tags would be a syntax error there.
        if (cfml.tags !== null && document.languageId !== CFSCRIPT_LANGUAGE_ID) {
            for (const snippet of cfml.tags) {
                const item = this.snippet2CompletionItem(snippet, true, document, position);
                this.markIfNewer(item, snippet.prefix, docs?.tag(snippet.prefix)?.since, target);
                completions.push(item);
            }
        }

        // https://github.com/ilich/vscode-coldfusion/issues/46
        // VS Code offers word-based suggestions only when no provider returns anything, and this provider always
        // does. So add the words ourselves, following the user's `editor.wordBasedSuggestions` setting.
        const labels = new Set(completions.map((item) => labelText(item).toLowerCase()));
        for (const word of this.documentWords(document, position)) {
            if (!labels.has(word.toLowerCase())) {
                const item = new vscode.CompletionItem(word, vscode.CompletionItemKind.Text);
                item.sortText = SORT_USABLE + word;
                completions.push(item);
            }
        }

        return completions;
    }

    /** A snippet newer than the target Lucee version stays, marked: a label note, sorted lower, the hover's warning. */
    private markIfNewer(
        item: vscode.CompletionItem,
        prefix: string,
        since: string | undefined,
        target: string | undefined,
    ): void {
        const warning = versionWarning(since, target);
        if (!warning || since === undefined) {
            item.sortText = SORT_USABLE + prefix;
            return;
        }

        item.label = { label: prefix, description: `needs Lucee ${neededVersion(since, target)}` };
        item.sortText = SORT_NEWER + prefix;
        const documentation = item.documentation instanceof vscode.MarkdownString ? item.documentation.value : "";
        item.documentation = new vscode.MarkdownString(`${warning}\n\n${documentation}`);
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
