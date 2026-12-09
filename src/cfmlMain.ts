"use strict";
import * as vscode from "vscode";
import { DocBoxCompletionProvider } from "./docbox/DocBoxCompletionProvider";
import { addDocBoxDocumentationCommand } from "./docbox/documentCommand";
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
}

export function activate(context: vscode.ExtensionContext) {
    activateCommentsSupport(context);
    activateSnippets(context);
    activateDocBox(context);
}

export function deactivate() {
    // TBD. It is not used at the moment.
}
