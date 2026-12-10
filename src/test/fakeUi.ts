import * as vscode from "vscode";
import type { DocBoxUi } from "../docbox/DocBoxCommands";

export interface Shown {
    kind: "info" | "warn" | "error";
    message: string;
    buttons: string[];
}

/** Records what the commands show and answers prompts from a queue of button labels. */
export class FakeUi implements DocBoxUi {
    public shown: Shown[] = [];
    public opened: string[] = [];
    public settings: string[] = [];
    public answers: (string | undefined)[] = [];
    public cancelAfterMs: number | undefined;

    private answer(kind: Shown["kind"], message: string, buttons: string[]) {
        this.shown.push({ kind, message, buttons });
        return Promise.resolve(this.answers.shift());
    }
    public info(message: string, ...buttons: string[]) {
        return this.answer("info", message, buttons);
    }
    public warn(message: string, ...buttons: string[]) {
        return this.answer("warn", message, buttons);
    }
    public error(message: string, ...buttons: string[]) {
        return this.answer("error", message, buttons);
    }
    /** Labels to choose in quick picks, in order; undefined dismisses. Without one, the first item. */
    public picks: (string | undefined)[] = [];
    /** The items each quick pick offered. */
    public offered: vscode.QuickPickItem[][] = [];
    public pick<T extends vscode.QuickPickItem>(items: T[], _placeHolder: string) {
        this.offered.push(items);
        if (this.picks.length === 0) {
            return Promise.resolve(items[0]);
        }

        const label = this.picks.shift();
        return Promise.resolve(label === undefined ? undefined : items.find((item) => item.label === label));
    }
    public pickFolder() {
        return Promise.resolve(undefined);
    }
    public openExternal(uri: vscode.Uri) {
        this.opened.push(uri.scheme === "file" ? uri.fsPath : uri.toString());
        return Promise.resolve(true);
    }
    public openSettings(settingId: string) {
        this.settings.push(settingId);
        return Promise.resolve();
    }
    public progress<T>(_title: string, task: (token: vscode.CancellationToken) => Thenable<T>): Thenable<T> {
        const source = new vscode.CancellationTokenSource();
        if (this.cancelAfterMs !== undefined) {
            setTimeout(() => source.cancel(), this.cancelAfterMs);
        }
        return task(source.token);
    }
}
