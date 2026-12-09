"use strict";
import * as vscode from "vscode";
import { DocBoxCommands } from "./docbox/DocBoxCommands";
import { DocBoxCompletionProvider } from "./docbox/DocBoxCompletionProvider";
import { addDocBoxDocumentationCommand } from "./docbox/documentCommand";
import { stopAllBox } from "./docbox/runBox";
import { ToggleCommentCommand } from "./editor/commands/ToggleCommentCommand";
import { CfmlSnippetsCompletionProvider } from "./editor/providers/CfmlSnippetsCompletionProvider";

export const LANGUAGE_ID = "cfml";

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

function activateSnippets(context: vscode.ExtensionContext) {
    if (!isEnabled("snippets.enabled")) {
        return;
    }

    const snippetsProvider = new CfmlSnippetsCompletionProvider();
    const provider = vscode.languages.registerCompletionItemProvider(LANGUAGE_ID, snippetsProvider);
    context.subscriptions.push(provider);
}

function activateDocBox(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(LANGUAGE_ID, new DocBoxCompletionProvider(), "*", "@"),
        vscode.commands.registerCommand("cfml.docbox.document", addDocBoxDocumentationCommand),
    );

    const output = vscode.window.createOutputChannel("DocBox");
    const commands = new DocBoxCommands(context, output);
    context.subscriptions.push(
        output,
        // Don't leave box (and its JVM) running after the window closes or reloads.
        { dispose: stopAllBox },
        vscode.commands.registerCommand("cfml.docbox.install", () => commands.install()),
        vscode.commands.registerCommand("cfml.docbox.generate", () => commands.generate()),
        vscode.commands.registerCommand("cfml.docbox.open", () => commands.open()),
    );
}

export function activate(context: vscode.ExtensionContext) {
    activateCommentsSupport(context);
    activateSnippets(context);
    activateDocBox(context);
}

export function deactivate() {
    // TBD. It is not used at the moment.
}
