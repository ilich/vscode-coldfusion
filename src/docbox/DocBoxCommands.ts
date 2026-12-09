import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { type BoxResult, isDocBoxMissing, runBox } from "./runBox";
import { type DocBoxSettings, generateArgs, outputLocation, readSettings } from "./settings";

const COMMANDBOX_INSTALL_URL = "https://commandbox.ortusbooks.com/setup/installation";
const GENERATED_DIRS_KEY = "cfml.docbox.generatedDirs";

const BOX_MISSING = "CommandBox (box) wasn't found. DocBox needs CommandBox.";
const DOCBOX_MISSING = "DocBox isn't installed in CommandBox.";
const GENERATE_FAILED = "DocBox generation failed. See the DocBox output for details.";
const INSTALL_FAILED = "DocBox installation failed. See the DocBox output for details.";
const NO_FOLDER = "Open a folder to use DocBox.";

/** The UI calls the commands make, so tests can answer prompts. */
export interface DocBoxUi {
    info(message: string, ...buttons: string[]): Thenable<string | undefined>;
    warn(message: string, ...buttons: string[]): Thenable<string | undefined>;
    error(message: string, ...buttons: string[]): Thenable<string | undefined>;
    pickFolder(): Thenable<vscode.WorkspaceFolder | undefined>;
    openExternal(uri: vscode.Uri): Thenable<boolean>;
    openSettings(settingId: string): Thenable<unknown>;
    /** Runs `task` with a cancellable progress notification. */
    progress<T>(title: string, task: (token: vscode.CancellationToken) => Thenable<T>): Thenable<T>;
}

export const windowUi: DocBoxUi = {
    info: (message, ...buttons) => vscode.window.showInformationMessage(message, ...buttons),
    warn: (message, ...buttons) => vscode.window.showWarningMessage(message, ...buttons),
    error: (message, ...buttons) => vscode.window.showErrorMessage(message, ...buttons),
    pickFolder: () => {
        const folders = vscode.workspace.workspaceFolders ?? [];
        return folders.length <= 1 ? Promise.resolve(folders[0]) : vscode.window.showWorkspaceFolderPick();
    },
    openExternal: (uri) => vscode.env.openExternal(uri),
    openSettings: (settingId) => vscode.commands.executeCommand("workbench.action.openSettings", settingId),
    progress: (title, task) =>
        vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title, cancellable: true },
            (_progress, token) => task(token),
        ),
};

export class DocBoxCommands {
    constructor(
        private readonly context: Pick<vscode.ExtensionContext, "workspaceState">,
        private readonly output: vscode.OutputChannel,
        private readonly ui: DocBoxUi = windowUi,
        private readonly settingsFor: (folder: vscode.WorkspaceFolder) => DocBoxSettings = readSettings,
    ) {}

    /** Runs `box install commandbox-docbox`. True when it succeeded. */
    public async install(folder?: vscode.WorkspaceFolder): Promise<boolean> {
        const target = await this.folder(folder);
        if (!target) {
            return false;
        }

        const settings = this.settingsFor(target);
        const result = await this.run("Installing DocBox", settings, ["install", "commandbox-docbox"], target);
        if (result.cancelled) {
            return false;
        }

        if (result.notFound) {
            await this.boxMissing();
            return false;
        }

        if (result.exitCode !== 0) {
            await this.failed(INSTALL_FAILED);
            return false;
        }

        void this.ui.info("DocBox installed.");
        return true;
    }

    /** Runs `box docbox generate` with the folder's settings. */
    public async generate(
        folder?: vscode.WorkspaceFolder,
        retried = false,
    ): Promise<"generated" | "failed" | "cancelled"> {
        const target = await this.folder(folder);
        if (!target) {
            return "cancelled";
        }

        const settings = this.settingsFor(target);
        const location = outputLocation(settings, target.uri.fsPath);
        const shown = this.shownPath(target, location.dir);
        if (!(await this.confirmOutputDir(location.dir, shown))) {
            return "cancelled";
        }

        // DocBox fails with "output directory not found" unless the folder exists.
        fs.mkdirSync(location.dir, { recursive: true });
        const args = generateArgs(settings, target.uri.fsPath);
        const result = await this.run("Generating DocBox documentation", settings, args, target);
        if (result.cancelled) {
            return "cancelled";
        }

        if (result.notFound) {
            await this.boxMissing();
            return "failed";
        }

        if (result.exitCode === 0) {
            await this.rememberOutputDir(location.dir);
            await this.succeeded(settings, location, shown);
            return "generated";
        }

        if (isDocBoxMissing(result.output) && !retried) {
            if (
                (await this.ui.error(DOCBOX_MISSING, "Install DocBox")) === "Install DocBox" &&
                (await this.install(target))
            ) {
                return this.generate(target, true);
            }

            return "failed";
        }

        await this.failed(GENERATE_FAILED);
        return "failed";
    }

    /** Opens the generated index.html in the browser. */
    public async open(folder?: vscode.WorkspaceFolder): Promise<void> {
        const target = await this.folder(folder);
        if (!target) {
            return;
        }

        const { dir } = outputLocation(this.settingsFor(target), target.uri.fsPath);
        const index = path.join(dir, "index.html");
        if (!fs.existsSync(index)) {
            await this.ui.error(
                `No HTML documentation found in ${this.shownPath(target, dir)}. Run CFML: Generate DocBox Documentation first.`,
            );
            return;
        }

        await this.ui.openExternal(vscode.Uri.file(index));
    }

    /** The given folder, else the active editor's, else one the user picks. */
    private async folder(folder?: vscode.WorkspaceFolder): Promise<vscode.WorkspaceFolder | undefined> {
        const editor = vscode.window.activeTextEditor;
        const target =
            folder ??
            (editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined) ??
            (await this.ui.pickFolder());
        if (!target && !vscode.workspace.workspaceFolders?.length) {
            await this.ui.error(NO_FOLDER);
        }

        return target;
    }

    /** The output folder as shown in messages: relative to the workspace folder when inside it. */
    private shownPath(folder: vscode.WorkspaceFolder, dir: string): string {
        const relative = path.relative(folder.uri.fsPath, dir);
        return relative === "" ? "." : relative.startsWith("..") || path.isAbsolute(relative) ? dir : relative;
    }

    /** Asks before writing into a non-empty folder that DocBox didn't fill earlier. */
    private async confirmOutputDir(dir: string, shown: string): Promise<boolean> {
        const known = this.context.workspaceState.get<string[]>(GENERATED_DIRS_KEY, []);
        const hasFiles = fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
        if (!hasFiles || known.includes(dir)) {
            return true;
        }

        const answer = await this.ui.warn(
            `\`${shown}\` already has files that DocBox didn't create. Generate into it anyway?`,
            "Generate",
            "Change Folder…",
        );
        if (answer === "Change Folder…") {
            await this.ui.openSettings("cfml.docbox.outputDir");
        }

        return answer === "Generate";
    }

    private async rememberOutputDir(dir: string): Promise<void> {
        const known = this.context.workspaceState.get<string[]>(GENERATED_DIRS_KEY, []);
        if (!known.includes(dir)) {
            await this.context.workspaceState.update(GENERATED_DIRS_KEY, [...known, dir]);
        }
    }

    private run(
        title: string,
        settings: DocBoxSettings,
        args: string[],
        folder: vscode.WorkspaceFolder,
    ): Thenable<BoxResult> {
        this.output.appendLine(`> ${settings.boxPath} ${args.join(" ")}`);
        return this.ui.progress(title, async (token) => {
            const result = await runBox(
                settings.boxPath,
                args,
                folder.uri.fsPath,
                (text) => this.output.append(text),
                token,
            );
            if (result.cancelled) {
                this.output.appendLine("Cancelled.");
            }

            return result;
        });
    }

    private async succeeded(settings: DocBoxSettings, location: { dir: string; file?: string }, shown: string) {
        const message = `DocBox documentation generated in ${shown}.`;
        if (settings.format === "HTML") {
            if ((await this.ui.info(message, "Open Documentation")) === "Open Documentation") {
                await this.ui.openExternal(vscode.Uri.file(path.join(location.dir, "index.html")));
            }
        } else if ((await this.ui.info(message, "Reveal in File Explorer")) === "Reveal in File Explorer") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(location.file ?? location.dir));
        }
    }

    private async boxMissing(): Promise<void> {
        const answer = await this.ui.error(BOX_MISSING, "Install CommandBox", "Set Path");
        if (answer === "Install CommandBox") {
            await this.ui.openExternal(vscode.Uri.parse(COMMANDBOX_INSTALL_URL));
        } else if (answer === "Set Path") {
            await this.ui.openSettings("cfml.docbox.boxPath");
        }
    }

    private async failed(message: string): Promise<void> {
        if ((await this.ui.error(message, "Show Output")) === "Show Output") {
            this.output.show();
        }
    }
}
