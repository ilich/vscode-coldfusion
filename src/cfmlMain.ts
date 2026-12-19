"use strict";
import * as vscode from "vscode";
import { DocBoxCommands } from "./docbox/DocBoxCommands";
import { DocBoxCompletionProvider } from "./docbox/DocBoxCompletionProvider";
import { addDocBoxDocumentationCommand } from "./docbox/documentCommand";
import { stopAllBox } from "./docbox/runBox";
import { ToggleCommentCommand } from "./editor/commands/ToggleCommentCommand";
import { CfmlSnippetsCompletionProvider } from "./editor/providers/CfmlSnippetsCompletionProvider";
import { LuceeCommands } from "./lucee/LuceeCommands";
import { LuceeTerminals } from "./lucee/LuceeTerminals";
import { readSettings } from "./docbox/settings";
import { windowUi } from "./docbox/DocBoxCommands";
import { fetchLuceeVersions } from "./lucee/serverJson";
import { CFML_LANGUAGES } from "./languages";
import { LuceeDocs } from "./docs/LuceeDocs";
import { openLuceeDocs } from "./docs/openDocsCommand";
import { LuceeDocsHoverProvider, TargetVersions } from "./docs/LuceeDocsHoverProvider";

function isEnabled(paramName: string, defaultValue: boolean = true): boolean {
    let enabled: boolean;
    const config = vscode.workspace.getConfiguration("cfml");
    if (config === null) {
        enabled = defaultValue;
    } else {
        enabled = config.get<boolean>(paramName, defaultValue);
    }

    return enabled;
}

function activateCommentsSupport(context: vscode.ExtensionContext) {
    const toggleComment = new ToggleCommentCommand();
    context.subscriptions.push(vscode.commands.registerCommand("cfml.toggleComment", toggleComment.execute));
}

/** The Lucee docs, loaded once on first use, and the target Lucee version per workspace folder (server.json). */
interface LuceeData {
    docs: () => Promise<LuceeDocs | undefined>;
    targets: TargetVersions;
}

function activateLuceeData(context: vscode.ExtensionContext): LuceeData {
    let loaded: Promise<LuceeDocs | undefined> | undefined;
    const targets = new TargetVersions();
    const watcher = vscode.workspace.createFileSystemWatcher("**/server.json");
    context.subscriptions.push(
        watcher,
        watcher.onDidChange(() => targets.clear()),
        watcher.onDidCreate(() => targets.clear()),
        watcher.onDidDelete(() => targets.clear()),
    );
    return { docs: () => (loaded ??= LuceeDocs.load()), targets };
}

function activateSnippets(context: vscode.ExtensionContext, { docs, targets }: LuceeData) {
    if (!isEnabled("snippets.enabled")) {
        return;
    }

    const snippetsProvider = new CfmlSnippetsCompletionProvider(docs, (document) => targets.get(document));
    const provider = vscode.languages.registerCompletionItemProvider(CFML_LANGUAGES, snippetsProvider);
    context.subscriptions.push(provider);
}

function activateDocBox(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(CFML_LANGUAGES, new DocBoxCompletionProvider(), "*", "@"),
        vscode.commands.registerCommand("cfml.docbox.document", addDocBoxDocumentationCommand),
    );

    const output = vscode.window.createOutputChannel("DocBox");
    const commands = new DocBoxCommands(output);
    context.subscriptions.push(
        output,
        commands,
        // Don't leave box (and its JVM) running after the window closes or reloads.
        { dispose: stopAllBox },
        vscode.commands.registerCommand("cfml.docbox.install", () => commands.install()),
        vscode.commands.registerCommand("cfml.docbox.generate", () => commands.generate()),
        vscode.commands.registerCommand("cfml.docbox.open", () => commands.open()),
    );
}

function activateLucee(context: vscode.ExtensionContext) {
    const output = vscode.window.createOutputChannel("Lucee");
    const terminals = new LuceeTerminals();
    const commands = new LuceeCommands(
        output,
        windowUi,
        (folder) => readSettings(folder).boxPath,
        fetchLuceeVersions,
        terminals,
    );
    context.subscriptions.push(
        output,
        terminals,
        vscode.commands.registerCommand("cfml.lucee.install", () => commands.install()),
        vscode.commands.registerCommand("cfml.lucee.update", () => commands.update()),
        vscode.commands.registerCommand("cfml.lucee.start", () => commands.start()),
        vscode.commands.registerCommand("cfml.lucee.stop", () => commands.stop()),
    );
}

function activateDocs(context: vscode.ExtensionContext, { docs, targets }: LuceeData) {
    context.subscriptions.push(
        vscode.commands.registerCommand("cfml.docs.open", async () =>
            openLuceeDocs(vscode.window.activeTextEditor, await docs(), windowUi),
        ),
        vscode.languages.registerHoverProvider(
            CFML_LANGUAGES,
            new LuceeDocsHoverProvider(
                docs,
                (document) => targets.get(document),
                () => isEnabled("docs.hover.enabled", false),
            ),
        ),
    );
}

export function activate(context: vscode.ExtensionContext) {
    const lucee = activateLuceeData(context);
    activateCommentsSupport(context);
    activateSnippets(context, lucee);
    activateDocBox(context);
    activateLucee(context);
    activateDocs(context, lucee);
}

export function deactivate() {
    // TBD. It is not used at the moment.
}
