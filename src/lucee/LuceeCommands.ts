import * as vscode from "vscode";
import { type DocBoxUi, windowUi } from "../docbox/DocBoxCommands";
import { type BoxResult, runBox } from "../docbox/runBox";
import { readSettings } from "../docbox/settings";
import { LuceeTerminals } from "./LuceeTerminals";
import { fetchLuceeVersions, readServerJsonEngine, type ServerEngine, serverEngine } from "./serverJson";

const COMMANDBOX_INSTALL_URL = "https://commandbox.ortusbooks.com/setup/installation";
const BOX_MISSING =
    "CommandBox isn't installed, or `box` isn't on your PATH. Lucee servers run in CommandBox: install CommandBox, restart VS Code, then try again.";
const SET_FAILED = "Couldn't update server.json. See the Lucee output for details.";
const STOP_FAILED = "Couldn't stop the Lucee server. See the Lucee output for details.";
const NO_FOLDER = "Open a folder to use a Lucee server.";

export type LuceeInstallResult = "installed" | "updated" | "unchanged" | "failed" | "cancelled";
export type LuceeStartResult = "started" | "running" | "failed" | "cancelled";
export type LuceeStopResult = "stopped" | "not running" | "failed" | "cancelled";

export class LuceeCommands {
    constructor(
        private readonly output: vscode.OutputChannel,
        private readonly ui: DocBoxUi = windowUi,
        private readonly boxPathFor: (folder: vscode.WorkspaceFolder) => string = (folder) =>
            readSettings(folder).boxPath,
        /** Stable Lucee versions, newest first. */
        private readonly listVersions: (signal: AbortSignal) => Promise<string[]> = fetchLuceeVersions,
        private readonly terminals: LuceeTerminals = new LuceeTerminals(),
    ) {}

    /**
     * Runs `box server start --console` in the folder's "Lucee: <folder>" terminal, like the Python
     * extension runs a file in a terminal: the terminal is reused, and the server's log streams into it.
     */
    public async start(folder?: vscode.WorkspaceFolder): Promise<LuceeStartResult> {
        const target = await this.folder(folder);
        if (!target) {
            return "cancelled";
        }

        const engine = readServerJsonEngine(target.uri.fsPath);
        if (engine.kind === "invalid") {
            await this.ui.error(`server.json isn't valid JSON (${engine.error}). Fix it, then try again.`);
            return "failed";
        }

        if (this.terminals.isRunning(target)) {
            this.terminals.show(target);
            await this.ui.info(
                `The Lucee server for ${target.name} is already running in its terminal. Run CFML: Stop Lucee Server to stop it.`,
            );
            return "running";
        }

        await this.terminals.run(target, this.boxPathFor(target), ["server", "start", "--console"]);
        return "started";
    }

    /**
     * Stops the folder's server: Ctrl+C in its terminal when it was started there, else `box server stop`
     * (for a server started in the background or outside VS Code).
     */
    public async stop(folder?: vscode.WorkspaceFolder): Promise<LuceeStopResult> {
        const target = await this.folder(folder);
        if (!target) {
            return "cancelled";
        }

        if (this.terminals.interrupt(target)) {
            return "stopped";
        }

        const result = await this.run(
            "Stopping the Lucee server",
            this.boxPathFor(target),
            ["server", "stop"],
            target.uri.fsPath,
        );
        if (result.cancelled) {
            return "cancelled";
        }

        if (result.notFound) {
            await this.boxMissing();
            return "failed";
        }

        if (result.exitCode !== 0) {
            if ((await this.ui.error(STOP_FAILED, "Show Output")) === "Show Output") {
                this.output.show();
            }

            return "failed";
        }

        if (/already stopped/i.test(result.output)) {
            await this.ui.info(`The Lucee server for ${target.name} isn't running.`);
            return "not running";
        }

        await this.ui.info(`Stopped the Lucee server for ${target.name}.`);
        return "stopped";
    }

    /**
     * Sets up Lucee for a folder whose server.json doesn't use it yet: the user picks the version (the
     * latest stable is selected) and `box server set app.cfengine=lucee@<version>` saves it. Never
     * changes the version of a folder that already uses Lucee: that is CFML: Update Lucee Server's job.
     * Doesn't start the server: CommandBox downloads the version the next time it starts.
     */
    public async install(folder?: vscode.WorkspaceFolder): Promise<LuceeInstallResult> {
        const target = await this.folder(folder);
        if (!target) {
            return "cancelled";
        }

        const engine = await this.readEngine(target);
        if (!engine) {
            return "failed";
        }

        if (engine.kind === "lucee") {
            const answer = await this.ui.info(
                `${target.name} already uses ${describe(engine.version)}. To change the version, run CFML: Update Lucee Server.`,
                "Update Lucee Server",
            );
            return answer === "Update Lucee Server" ? this.update(target) : "unchanged";
        }

        if (engine.kind === "other") {
            const answer = await this.ui.warn(
                `${target.name}'s server uses \`${engine.cfengine}\` (server.json). Switch it to Lucee?`,
                "Switch to Lucee",
            );
            if (answer !== "Switch to Lucee") {
                return "cancelled";
            }
        }

        const version = await this.chooseVersion(target, undefined);
        if (version === undefined) {
            return "cancelled";
        }

        if (!(await this.setVersion(target, version))) {
            return "failed";
        }

        await this.ui.info(
            `Lucee ${version} is set up for ${target.name} in server.json. CommandBox downloads it the first time the server starts (CFML: Start Lucee Server).`,
        );
        return "installed";
    }

    /**
     * Changes the Lucee version of a folder that already uses Lucee, to one the user picks (the latest
     * stable is selected). It first updates CommandBox's CFConfig module, which reads each server's
     * settings at startup and must know the Lucee version (CFConfig 2.8 couldn't start Lucee 8).
     */
    public async update(folder?: vscode.WorkspaceFolder): Promise<LuceeInstallResult> {
        const target = await this.folder(folder);
        if (!target) {
            return "cancelled";
        }

        const engine = await this.readEngine(target);
        if (!engine) {
            return "failed";
        }

        if (engine.kind !== "lucee") {
            const uses = engine.kind === "none" ? "doesn't use Lucee yet" : `uses \`${engine.cfengine}\`, not Lucee`;
            const answer = await this.ui.info(
                `${target.name}'s server ${uses}. Run CFML: Install Lucee Server to set it up.`,
                "Install Lucee Server",
            );
            return answer === "Install Lucee Server" ? this.install(target) : "cancelled";
        }

        const version = await this.chooseVersion(target, engine.version);
        if (version === undefined) {
            return "cancelled";
        }

        const cfconfig = await this.run(
            "Updating CFConfig",
            this.boxPathFor(target),
            ["install", "commandbox-cfconfig", "--system", "--force"],
            target.uri.fsPath,
        );
        if (
            !(await this.succeeded(
                cfconfig,
                "Couldn't update CFConfig, so Lucee wasn't updated. See the Lucee output for details.",
            ))
        ) {
            return cfconfig.cancelled ? "cancelled" : "failed";
        }

        if (engine.version === version) {
            await this.ui.info(`CFConfig updated. ${target.name} already uses Lucee ${version}.`);
            return "unchanged";
        }

        if (!(await this.setVersion(target, version))) {
            return "failed";
        }

        await this.ui.info(
            `Updated ${target.name} from ${describe(engine.version)} to Lucee ${version}, and updated CFConfig. If the server is running, stop and start it to use the new version.`,
        );
        return "updated";
    }

    /** The engine in the folder's server.json, or undefined after reporting invalid JSON. */
    private async readEngine(target: vscode.WorkspaceFolder): Promise<ServerEngine | undefined> {
        const read = readServerJsonEngine(target.uri.fsPath);
        if (read.kind === "invalid") {
            await this.ui.error(`server.json isn't valid JSON (${read.error}). Fix it, then try again.`);
            return undefined;
        }

        return serverEngine(read.kind === "found" ? read.cfengine : undefined);
    }

    /** Lets the user pick a stable Lucee version from ForgeBox, newest (selected) first. */
    private async chooseVersion(
        target: vscode.WorkspaceFolder,
        current: string | undefined,
    ): Promise<string | undefined> {
        const versions = await this.ui.progress("Getting the Lucee versions", async (token) => {
            const abort = new AbortController();
            const subscription = token.onCancellationRequested(() => abort.abort());
            try {
                return await this.listVersions(abort.signal);
            } catch (error) {
                return token.isCancellationRequested ? undefined : (error as Error);
            } finally {
                subscription.dispose();
            }
        });
        if (versions === undefined) {
            return undefined;
        }

        if (versions instanceof Error) {
            this.output.appendLine(`Couldn't get the Lucee versions from ForgeBox: ${versions.message}`);
            await this.ui.error(`Couldn't get the Lucee versions from ForgeBox: ${versions.message}.`);
            return undefined;
        }

        const items = versions.map((version, index) => ({
            label: version,
            description: [index === 0 ? "latest" : "", version === current ? "current" : ""].filter(Boolean).join(", "),
        }));
        const picked = await this.ui.pick(items, `Lucee version for ${target.name} (the latest is selected)`);
        return picked?.label;
    }

    /** Saves the version in server.json with `box server set`. */
    private async setVersion(target: vscode.WorkspaceFolder, version: string): Promise<boolean> {
        const result = await this.run(
            `Setting Lucee ${version}`,
            this.boxPathFor(target),
            ["server", "set", `app.cfengine=lucee@${version}`],
            target.uri.fsPath,
        );
        return this.succeeded(result, SET_FAILED);
    }

    /** Reports a failed `box` run. True when it succeeded. */
    private async succeeded(result: BoxResult, failure: string): Promise<boolean> {
        if (result.cancelled) {
            return false;
        }

        if (result.notFound) {
            await this.boxMissing();
            return false;
        }

        if (result.exitCode !== 0) {
            if ((await this.ui.error(failure, "Show Output")) === "Show Output") {
                this.output.show();
            }

            return false;
        }

        return true;
    }

    /** The given folder, else the active editor's, else one the user picks. */
    private async folder(folder?: vscode.WorkspaceFolder): Promise<vscode.WorkspaceFolder | undefined> {
        const editor = vscode.window.activeTextEditor;
        const active = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
        const target = folder ?? active ?? (await this.ui.pickFolder());
        if (!target && !vscode.workspace.workspaceFolders?.length) {
            await this.ui.error(NO_FOLDER);
        }

        return target;
    }

    private run(title: string, boxPath: string, args: string[], cwd: string): Thenable<BoxResult> {
        this.output.appendLine(`> ${boxPath} ${args.join(" ")}`);
        return this.ui.progress(title, async (token) => {
            const result = await runBox(boxPath, args, cwd, (text) => this.output.append(text), token);
            if (result.cancelled) {
                this.output.appendLine("Cancelled.");
            }

            return result;
        });
    }

    private async boxMissing(): Promise<void> {
        const answer = await this.ui.error(BOX_MISSING, "Install CommandBox", "Set Path");
        if (answer === "Install CommandBox") {
            await this.ui.openExternal(vscode.Uri.parse(COMMANDBOX_INSTALL_URL));
        } else if (answer === "Set Path") {
            await this.ui.openSettings("cfml.docbox.boxPath");
        }
    }
}

/** "Lucee 6.2.9+4", or "Lucee (no version set)" for plain `lucee`. */
function describe(version: string | undefined): string {
    return `Lucee ${version ?? "(no version set)"}`;
}
