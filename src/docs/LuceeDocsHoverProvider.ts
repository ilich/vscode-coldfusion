import * as vscode from "vscode";
import type { DocEntry, DocParam } from "./docsFile";
import type { LuceeDocs } from "./LuceeDocs";
import { definedFunctions, resolveSymbol } from "./cfmlSymbols";
import type { DocSymbol } from "./cfmlSymbols";
import { attributeMarkdown, entryMarkdown } from "./hoverMarkdown";
import { targetLuceeVersion } from "./luceeVersion";

export interface DocsMatch {
    symbol: DocSymbol;
    entries: DocEntry[];
    param?: DocParam;
}

/** The docs for the word at offset, or undefined. Drops names defined in the document and names the docs don't know. */
export function findDocs(docs: LuceeDocs, text: string, offset: number, scriptOnly: boolean): DocsMatch | undefined {
    const symbol = resolveSymbol(text, offset, scriptOnly);
    if (!symbol) {
        return undefined;
    }

    switch (symbol.kind) {
        case "function": {
            const entry = docs.function(symbol.name);
            if (!entry || definedFunctions(text).has(symbol.name.toLowerCase())) {
                return undefined;
            }
            return { symbol, entries: [entry] };
        }
        case "member": {
            const entries = docs.members(symbol.name);
            if (entries.length === 0 || definedFunctions(text).has(symbol.name.toLowerCase())) {
                return undefined;
            }
            return { symbol, entries };
        }
        case "tag": {
            const entry = docs.tag(symbol.name);
            return entry ? { symbol, entries: [entry] } : undefined;
        }
        case "attribute": {
            const tag = docs.tag(symbol.tag);
            const name = symbol.name.toLowerCase();
            const param = tag?.params.find(
                (p) => p.name.toLowerCase() === name || p.aliases?.some((a) => a.toLowerCase() === name),
            );
            return tag && param ? { symbol, entries: [tag], param } : undefined;
        }
    }
}

/**
 * Script-only: a .cfs file (language cfscript), or a .cfc with no "<cf" (case-insensitive). Every other CFML
 * document, such as a .cfm page, is markup, so plain HTML and JavaScript are not read as CFScript.
 */
export function isScriptOnly(document: vscode.TextDocument): boolean {
    if (document.languageId === "cfscript") {
        return true;
    }
    return document.fileName.toLowerCase().endsWith(".cfc") && !/<cf/i.test(document.getText());
}

export class LuceeDocsHoverProvider implements vscode.HoverProvider {
    /**
     * target: the document's target Lucee version, undefined for latest.
     * enabled: read on every hover, so the cfml.docs.hover.enabled setting applies without a reload.
     */
    constructor(
        private readonly docs: () => Promise<LuceeDocs | undefined>,
        private readonly target: (document: vscode.TextDocument) => string | undefined,
        private readonly enabled: () => boolean = () => true,
    ) {}

    async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
        if (!this.enabled()) {
            return undefined;
        }

        const docs = await this.docs();
        if (!docs) {
            return undefined;
        }

        const text = document.getText();
        const match = findDocs(docs, text, document.offsetAt(position), isScriptOnly(document));
        if (!match) {
            return undefined;
        }

        const target = this.target(document);
        const contents = match.param
            ? attributeMarkdown(match.entries[0], match.param, target)
            : new vscode.MarkdownString(match.entries.map((e) => entryMarkdown(e, target).value).join("\n\n---\n\n"));
        const range = new vscode.Range(document.positionAt(match.symbol.start), document.positionAt(match.symbol.end));
        return new vscode.Hover(contents, range);
    }
}

/** Caches targetLuceeVersion per workspace folder; clear() on server.json changes. */
export class TargetVersions {
    private readonly cache = new Map<string, string | undefined>();

    get(document: vscode.TextDocument): string | undefined {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
        if (folder === undefined) {
            return undefined;
        }

        if (!this.cache.has(folder)) {
            this.cache.set(folder, targetLuceeVersion(folder));
        }
        return this.cache.get(folder);
    }

    clear(): void {
        this.cache.clear();
    }
}
