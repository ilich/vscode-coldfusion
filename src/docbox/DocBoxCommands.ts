import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { DocsServer, DocsServerError } from "./DocsServer";
import { type BoxResult, isDocBoxMissing, runBox } from "./runBox";
import { type DocBoxSettings, generateArgs, outputLocation, readSettings } from "./settings";

const COMMANDBOX_INSTALL_URL = "https://commandbox.ortusbooks.com/setup/installation";
/** A file that each DocBox format writes into its output folder. */
const DOCBOX_MARKERS = ["overview-summary.html", "overview-summary.json", "docbox.uml"];

const BOX_MISSING =
    "CommandBox isn't installed, or `box` isn't on your PATH. DocBox runs in CommandBox: install CommandBox, restart VS Code, then try again.";
const DOCBOX_MISSING =
    "DocBox isn't installed in CommandBox. Install it now? This runs `box install commandbox-docbox`.";
const INSTALLED = "DocBox installed. Run CFML: Generate DocBox Documentation to build your documentation.";
const GENERATE_FAILED = "DocBox generation failed. See the DocBox output for details.";
const INSTALL_FAILED = "DocBox installation failed. See the DocBox output for details.";
const NO_FOLDER = "Open a folder to use DocBox.";

/** The UI calls the commands make, so tests can answer prompts. */
export interface DocBoxUi {
    info(message: string, ...buttons: string[]): Thenable<string | undefined>;
    warn(message: string, ...buttons: string[]): Thenable<string | undefined>;
    error(message: string, ...buttons: string[]): Thenable<string | undefined>;
    pickFolder(): Thenable<vscode.WorkspaceFolder | undefined>;
    /** A quick pick; its first item is selected when it opens. */
    pick<T extends vscode.QuickPickItem>(items: T[], placeHolder: string): Thenable<T | undefined>;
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
    pick: (items, placeHolder) => vscode.window.showQuickPick(items, { placeHolder }),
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
        private readonly output: vscode.OutputChannel,
        private readonly ui: DocBoxUi = windowUi,
        private readonly settingsFor: (folder?: vscode.WorkspaceFolder) => DocBoxSettings = readSettings,
        // In a remote window, VS Code forwards the port under another host name.
        private readonly docsServer: DocsServer = new DocsServer(() => vscode.env.remoteName !== undefined),
    ) {}

    /** Stops the documentation servers. */
    public dispose(): void {
        this.docsServer.dispose();
    }

    /**
     * Runs `box install commandbox-docbox`. True when it succeeded. DocBox installs into CommandBox
     * itself, so no workspace folder is needed: without one it runs in the home folder.
     * `announce` shows the success message that points to generating the documentation.
     */
    public async install(folder?: vscode.WorkspaceFolder, announce = true): Promise<boolean> {
        const target = folder ?? this.activeFolder();
        const settings = this.settingsFor(target);
        const cwd = target?.uri.fsPath ?? os.homedir();
        const result = await this.run("Installing DocBox", settings, ["install", "commandbox-docbox"], cwd);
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

        if (announce) {
            void this.ui.info(INSTALLED, "Generate Documentation").then((answer) => {
                if (answer === "Generate Documentation") {
                    void this.generate(target);
                }
            });
        }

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
        if (fs.existsSync(location.dir) && !fs.statSync(location.dir).isDirectory()) {
            const answer = await this.ui.error(
                `\`${shown}\` is a file, not a folder. Choose another folder for the documentation.`,
                "Change Folder…",
            );
            if (answer === "Change Folder…") {
                await this.ui.openSettings("cfml.docbox.outputDir");
            }

            return "failed";
        }

        if (!(await this.confirmOutputDir(location.dir, shown))) {
            return "cancelled";
        }

        // DocBox fails with "output directory not found" unless the folder exists.
        const created = !fs.existsSync(location.dir);
        fs.mkdirSync(location.dir, { recursive: true });
        const args = generateArgs(settings, target.uri.fsPath);
        const result = await this.run("Generating DocBox documentation", settings, args, target.uri.fsPath);
        const succeeded = result.exitCode === 0 && !result.cancelled && !result.notFound;
        if (created && !succeeded) {
            this.removeIfEmpty(location.dir);
        }

        if (result.cancelled) {
            return "cancelled";
        }

        if (result.notFound) {
            await this.boxMissing();
            return "failed";
        }

        if (result.exitCode === 0) {
            await this.succeeded(settings, location, shown);
            return "generated";
        }

        if (isDocBoxMissing(result.output) && !retried) {
            if (
                (await this.ui.error(DOCBOX_MISSING, "Install DocBox")) === "Install DocBox" &&
                (await this.install(target, false))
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

        const settings = this.settingsFor(target);
        const { dir } = outputLocation(settings, target.uri.fsPath);
        const index = path.join(dir, "index.html");
        if (!fs.existsSync(index)) {
            await this.ui.error(
                `No HTML documentation found in ${this.shownPath(target, dir)}. Run CFML: Generate DocBox Documentation first.`,
            );
            return;
        }

        await this.openInBrowser(settings, dir);
    }

    /**
     * Serves `dir` over HTTP and opens its index.html: DocBox loads class pages with fetch(), which
     * browsers block for file:// pages.
     */
    private async openInBrowser(settings: DocBoxSettings, dir: string): Promise<void> {
        let base: string;
        try {
            base = await this.docsServer.url(dir, settings.serverPort);
        } catch (error) {
            const port = error instanceof DocsServerError ? error.port : settings.serverPort;
            const code = error instanceof DocsServerError ? error.code : undefined;
            const message =
                code === "EADDRINUSE"
                    ? `Port ${port} is already in use, so the DocBox documentation can't be served. Choose another port, or 0 for any free port.`
                    : code === "EACCES"
                      ? `Port ${port} needs administrator rights, so the DocBox documentation can't be served. Choose a port above 1024, or 0 for any free port.`
                      : `Couldn't start the DocBox documentation server: ${(error as Error).message}`;
            this.output.appendLine(message);
            if ((await this.ui.error(message, "Change Port…")) === "Change Port…") {
                await this.ui.openSettings("cfml.docbox.serverPort");
            }

            return;
        }

        const uri = await vscode.env.asExternalUri(vscode.Uri.parse(`${base}index.html`));
        await this.ui.openExternal(uri);
    }

    /** The active editor's workspace folder. */
    private activeFolder(): vscode.WorkspaceFolder | undefined {
        const editor = vscode.window.activeTextEditor;
        return editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
    }

    /** The given folder, else the active editor's, else one the user picks. */
    private async folder(folder?: vscode.WorkspaceFolder): Promise<vscode.WorkspaceFolder | undefined> {
        const target = folder ?? this.activeFolder() ?? (await this.ui.pickFolder());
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

    /**
     * Asks before writing into a folder with files that DocBox didn't create. Hidden files such as
     * `.DS_Store` don't count, and a folder holding earlier DocBox output (any format) doesn't ask.
     */
    private async confirmOutputDir(dir: string, shown: string): Promise<boolean> {
        const entries = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => !name.startsWith(".")) : [];
        if (entries.length === 0 || entries.some((name) => DOCBOX_MARKERS.includes(name))) {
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

    /** Removes a folder this command created when the run left nothing in it. */
    private removeIfEmpty(dir: string): void {
        try {
            fs.rmdirSync(dir);
        } catch {
            // Not empty, or already gone.
        }
    }

    private run(title: string, settings: DocBoxSettings, args: string[], cwd: string): Thenable<BoxResult> {
        this.output.appendLine(`> ${settings.boxPath} ${args.join(" ")}`);
        return this.ui.progress(title, async (token) => {
            const result = await runBox(settings.boxPath, args, cwd, (text) => this.output.append(text), token);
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
                await this.openInBrowser(settings, location.dir);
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
