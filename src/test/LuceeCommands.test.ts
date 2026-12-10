import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { LuceeCommands } from "../lucee/LuceeCommands";
import { INTERRUPT, LuceeTerminals, quote, type TerminalHost } from "../lucee/LuceeTerminals";
import { FakeBox } from "./fakeBox";
import { FakeUi } from "./fakeUi";

const VERSIONS = ["8.0.0+310", "7.1.2+195", "6.2.9+4"];
const LATEST = VERSIONS[0];
const CFCONFIG = ["install", "commandbox-cfconfig", "--system", "--force"];

/** A terminal that records what is sent to it, with or without shell integration. */
class FakeTerminal {
    public sent: string[] = [];
    public executed: { executable: string; args: string[]; execution: vscode.TerminalShellExecution }[] = [];
    public shown = 0;
    public shellIntegration: vscode.TerminalShellIntegration | undefined;

    constructor(
        public readonly options: vscode.TerminalOptions,
        withShellIntegration: boolean,
    ) {
        if (withShellIntegration) {
            this.shellIntegration = {
                executeCommand: (executable: string, args: string[]) => {
                    const execution = {
                        commandLine: { value: executable },
                    } as unknown as vscode.TerminalShellExecution;
                    this.executed.push({ executable, args, execution });
                    return execution;
                },
            } as unknown as vscode.TerminalShellIntegration;
        }
    }
    public show() {
        this.shown++;
    }
    public sendText(text: string, addNewLine = true) {
        this.sent.push(addNewLine ? text + "\n" : text);
    }
}

class FakeTerminalHost implements TerminalHost {
    public created: FakeTerminal[] = [];
    public shellIntegration = false;
    public readonly closed = new vscode.EventEmitter<vscode.Terminal>();
    public readonly ended = new vscode.EventEmitter<vscode.TerminalShellExecutionEndEvent>();
    public readonly changed = new vscode.EventEmitter<vscode.TerminalShellIntegrationChangeEvent>();
    public onDidClose = this.closed.event;
    public onDidEndExecution = this.ended.event;
    public onDidChangeShellIntegration = this.changed.event;

    public create(options: vscode.TerminalOptions): vscode.Terminal {
        const terminal = new FakeTerminal(options, this.shellIntegration);
        this.created.push(terminal);
        return terminal as unknown as vscode.Terminal;
    }
}

suite("Lucee commands", () => {
    let box: FakeBox;
    let root: string;
    let folder: vscode.WorkspaceFolder;
    let ui: FakeUi;
    let boxPath: string;
    let versions: (signal: AbortSignal) => Promise<string[]>;
    let commands: LuceeCommands;
    let host: FakeTerminalHost;
    let terminals: LuceeTerminals;
    const output = vscode.window.createOutputChannel("Lucee test");

    suiteSetup(function () {
        if (process.platform === "win32") {
            this.skip();
        }
    });

    setup(() => {
        box = new FakeBox({ "server set": { output: `Set app.cfengine = lucee@${LATEST}\n` } });
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lucee-commands-")));
        const dir = path.join(root, "my site");
        fs.mkdirSync(dir);
        folder = { uri: vscode.Uri.file(dir), name: "my site", index: 0 };
        ui = new FakeUi();
        boxPath = box.path;
        versions = () => Promise.resolve(VERSIONS);
        host = new FakeTerminalHost();
        terminals = new LuceeTerminals(host, 0);
        commands = new LuceeCommands(
            output,
            ui,
            () => boxPath,
            (signal) => versions(signal),
            terminals,
        );
    });

    teardown(() => {
        terminals.dispose();
        box.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });

    const writeServerJson = (json: unknown) =>
        fs.writeFileSync(path.join(folder.uri.fsPath, "server.json"), JSON.stringify(json));

    const boxArgs = () => box.calls().map((call) => call.args);

    test("install offers the stable versions, latest first and selected, and saves the choice", async () => {
        assert.strictEqual(await commands.install(folder), "installed");
        assert.deepStrictEqual(
            ui.offered[0].map((item) => [item.label, item.description]),
            [
                [LATEST, "latest"],
                ["7.1.2+195", ""],
                ["6.2.9+4", ""],
            ],
        );
        assert.deepStrictEqual(box.calls(), [
            { args: ["server", "set", `app.cfengine=lucee@${LATEST}`], cwd: folder.uri.fsPath },
        ]);
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "info",
                message: `Lucee ${LATEST} is set up for my site in server.json. CommandBox downloads it the first time the server starts (CFML: Start Lucee Server).`,
                buttons: [],
            },
        ]);
    });

    test("install saves an older version the user picks, and does nothing when the pick is dismissed", async () => {
        ui.picks = ["7.1.2+195", undefined];
        assert.strictEqual(await commands.install(folder), "installed");
        assert.deepStrictEqual(boxArgs(), [["server", "set", "app.cfengine=lucee@7.1.2+195"]]);

        fs.rmSync(path.join(folder.uri.fsPath, "server.json"), { force: true });
        assert.strictEqual(await commands.install(folder), "cancelled");
        assert.strictEqual(box.calls().length, 1);
    });

    test("install never changes a folder that already uses Lucee", async () => {
        writeServerJson({ app: { cfengine: "lucee@6.2.9+4" } });
        assert.strictEqual(await commands.install(folder), "unchanged");
        assert.deepStrictEqual(box.calls(), []);
        assert.deepStrictEqual(ui.offered, []);
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "info",
                message: "my site already uses Lucee 6.2.9+4. To change the version, run CFML: Update Lucee Server.",
                buttons: ["Update Lucee Server"],
            },
        ]);
    });

    test("install's Update Lucee Server button runs the update", async () => {
        writeServerJson({ app: { cfengine: "lucee@6.2.9+4" } });
        ui.answers = ["Update Lucee Server"];
        assert.strictEqual(await commands.install(folder), "updated");
        assert.deepStrictEqual(boxArgs(), [CFCONFIG, ["server", "set", `app.cfengine=lucee@${LATEST}`]]);
    });

    test("install asks before replacing another engine", async () => {
        writeServerJson({ app: { cfengine: "adobe@2025" } });
        assert.strictEqual(await commands.install(folder), "cancelled");
        assert.deepStrictEqual(box.calls(), []);
        assert.deepStrictEqual(ui.shown[0], {
            kind: "warn",
            message: "my site's server uses `adobe@2025` (server.json). Switch it to Lucee?",
            buttons: ["Switch to Lucee"],
        });

        ui.answers = ["Switch to Lucee"];
        assert.strictEqual(await commands.install(folder), "installed");
        assert.deepStrictEqual(boxArgs(), [["server", "set", `app.cfengine=lucee@${LATEST}`]]);
    });

    test("update updates CFConfig, then saves the picked version, marking the current one", async () => {
        writeServerJson({ app: { cfengine: "lucee@7.1.2+195" } });
        assert.strictEqual(await commands.update(folder), "updated");
        assert.deepStrictEqual(
            ui.offered[0].map((item) => [item.label, item.description]),
            [
                [LATEST, "latest"],
                ["7.1.2+195", "current"],
                ["6.2.9+4", ""],
            ],
        );
        assert.deepStrictEqual(box.calls(), [
            { args: CFCONFIG, cwd: folder.uri.fsPath },
            { args: ["server", "set", `app.cfengine=lucee@${LATEST}`], cwd: folder.uri.fsPath },
        ]);
        assert.strictEqual(
            ui.shown[0].message,
            `Updated my site from Lucee 7.1.2+195 to Lucee ${LATEST}, and updated CFConfig. If the server is running, stop and start it to use the new version.`,
        );
    });

    test("update can go back to an older version, or keep the current one (still updating CFConfig)", async () => {
        writeServerJson({ app: { cfengine: `lucee@${LATEST}` } });
        ui.picks = ["6.2.9+4"];
        assert.strictEqual(await commands.update(folder), "updated");
        assert.deepStrictEqual(boxArgs(), [CFCONFIG, ["server", "set", "app.cfengine=lucee@6.2.9+4"]]);

        writeServerJson({ app: { cfengine: "lucee@6.2.9+4" } });
        ui.picks = ["6.2.9+4"];
        assert.strictEqual(await commands.update(folder), "unchanged");
        assert.deepStrictEqual(boxArgs().slice(2), [CFCONFIG]);
        assert.strictEqual(ui.shown[1].message, "CFConfig updated. my site already uses Lucee 6.2.9+4.");
    });

    test("update changes nothing when the pick is dismissed", async () => {
        writeServerJson({ app: { cfengine: "lucee@6.2.9+4" } });
        ui.picks = [undefined];
        assert.strictEqual(await commands.update(folder), "cancelled");
        assert.deepStrictEqual(box.calls(), []);
    });

    test("update doesn't save the version when CFConfig fails to update", async () => {
        writeServerJson({ app: { cfengine: "lucee@6.2.9+4" } });
        box.reply({ "install commandbox-cfconfig": { output: "boom\n", exit: 1 } });
        assert.strictEqual(await commands.update(folder), "failed");
        assert.deepStrictEqual(boxArgs(), [CFCONFIG]);
        assert.deepStrictEqual(ui.shown[0], {
            kind: "error",
            message: "Couldn't update CFConfig, so Lucee wasn't updated. See the Lucee output for details.",
            buttons: ["Show Output"],
        });
    });

    test("update points to install when the folder doesn't use Lucee", async () => {
        assert.strictEqual(await commands.update(folder), "cancelled");
        writeServerJson({ app: { cfengine: "adobe@2025" } });
        assert.strictEqual(await commands.update(folder), "cancelled");
        assert.deepStrictEqual(box.calls(), []);
        assert.deepStrictEqual(
            ui.shown.map((shown) => [shown.message, shown.buttons]),
            [
                [
                    "my site's server doesn't use Lucee yet. Run CFML: Install Lucee Server to set it up.",
                    ["Install Lucee Server"],
                ],
                [
                    "my site's server uses `adobe@2025`, not Lucee. Run CFML: Install Lucee Server to set it up.",
                    ["Install Lucee Server"],
                ],
            ],
        );
    });

    test("reports invalid server.json without running box", async () => {
        fs.writeFileSync(path.join(folder.uri.fsPath, "server.json"), "{ not json");
        assert.strictEqual(await commands.install(folder), "failed");
        assert.strictEqual(await commands.update(folder), "failed");
        assert.deepStrictEqual(box.calls(), []);
        assert.ok(ui.shown[0].message.startsWith("server.json isn't valid JSON"), ui.shown[0].message);
    });

    test("reports when ForgeBox can't be reached", async () => {
        versions = () => Promise.reject(new Error("getaddrinfo ENOTFOUND www.forgebox.io"));
        assert.strictEqual(await commands.install(folder), "cancelled");
        assert.deepStrictEqual(box.calls(), []);
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "error",
                message: "Couldn't get the Lucee versions from ForgeBox: getaddrinfo ENOTFOUND www.forgebox.io.",
                buttons: [],
            },
        ]);
    });

    test("cancelling the version lookup stops", async () => {
        ui.cancelAfterMs = 20;
        versions = (signal) =>
            new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
        assert.strictEqual(await commands.install(folder), "cancelled");
        assert.deepStrictEqual(ui.shown, []);
        assert.deepStrictEqual(ui.offered, []);
    });

    test("guides installing CommandBox when box is missing", async () => {
        boxPath = path.join(root, "no-such-box");
        ui.answers = ["Set Path"];
        assert.strictEqual(await commands.install(folder), "failed");
        assert.deepStrictEqual(ui.shown[0].buttons, ["Install CommandBox", "Set Path"]);
        assert.deepStrictEqual(ui.settings, ["cfml.docbox.boxPath"]);
    });

    test("offers the output when box server set fails", async () => {
        box.reply({ "server set": { output: "boom\n", exit: 1 } });
        assert.strictEqual(await commands.install(folder), "failed");
        assert.deepStrictEqual(ui.shown[0], {
            kind: "error",
            message: "Couldn't update server.json. See the Lucee output for details.",
            buttons: ["Show Output"],
        });
    });

    test("start runs box server start --console in a reused folder terminal", async () => {
        assert.strictEqual(await commands.start(folder), "started");
        assert.strictEqual(host.created.length, 1);
        const [terminal] = host.created;
        assert.strictEqual(terminal.options.name, "Lucee: my site");
        assert.strictEqual((terminal.options.cwd as vscode.Uri).fsPath, folder.uri.fsPath);
        assert.deepStrictEqual(terminal.sent, [`${boxPath} server start --console\n`]);
        assert.strictEqual(terminal.shown, 1);

        // Running already: show the terminal, don't start a second server.
        assert.strictEqual(await commands.start(folder), "running");
        assert.strictEqual(terminal.sent.length, 1);
        assert.strictEqual(ui.shown[0].kind, "info");

        // Stopped: the same terminal is reused.
        assert.strictEqual(await commands.stop(folder), "stopped");
        assert.strictEqual(await commands.start(folder), "started");
        assert.strictEqual(host.created.length, 1);
        assert.deepStrictEqual(terminal.sent, [
            `${boxPath} server start --console\n`,
            INTERRUPT,
            `${boxPath} server start --console\n`,
        ]);
        assert.deepStrictEqual(box.calls(), []);
    });

    test("start uses shell integration when the terminal has it, and tracks when the server ends", async () => {
        host.shellIntegration = true;
        await commands.start(folder);
        const [terminal] = host.created;
        assert.deepStrictEqual(
            terminal.executed.map(({ executable, args }) => ({ executable, args })),
            [{ executable: boxPath, args: ["server", "start", "--console"] }],
        );
        assert.deepStrictEqual(terminal.sent, []);
        assert.ok(terminals.isRunning(folder));

        // The server ended on its own (for example Ctrl+C typed in the terminal).
        host.ended.fire({ execution: terminal.executed[0].execution } as vscode.TerminalShellExecutionEndEvent);
        assert.ok(!terminals.isRunning(folder));
    });

    test("closing the terminal forgets it", async () => {
        await commands.start(folder);
        host.closed.fire(host.created[0] as unknown as vscode.Terminal);
        assert.ok(!terminals.isRunning(folder));
        await commands.start(folder);
        assert.strictEqual(host.created.length, 2);
    });

    test("start reports invalid server.json", async () => {
        fs.writeFileSync(path.join(folder.uri.fsPath, "server.json"), "{ not json");
        assert.strictEqual(await commands.start(folder), "failed");
        assert.deepStrictEqual(host.created, []);
    });

    test("stop runs box server stop for a server not started in the terminal", async () => {
        box.reply({ "server stop": { output: "Stopping server my site...\n" } });
        assert.strictEqual(await commands.stop(folder), "stopped");
        assert.deepStrictEqual(box.calls(), [{ args: ["server", "stop"], cwd: folder.uri.fsPath }]);
        assert.deepStrictEqual(ui.shown[0].message, "Stopped the Lucee server for my site.");

        box.reply({ "server stop": { output: "my site already stopped.\n" } });
        assert.strictEqual(await commands.stop(folder), "not running");
        assert.deepStrictEqual(ui.shown[1].message, "The Lucee server for my site isn't running.");
    });

    test("stop guides installing CommandBox and offers the output on failure", async () => {
        boxPath = path.join(root, "no-such-box");
        assert.strictEqual(await commands.stop(folder), "failed");
        assert.deepStrictEqual(ui.shown[0].buttons, ["Install CommandBox", "Set Path"]);

        boxPath = box.path;
        box.reply({ "server stop": { output: "boom\n", exit: 1 } });
        assert.strictEqual(await commands.stop(folder), "failed");
        assert.deepStrictEqual(ui.shown[1].buttons, ["Show Output"]);
    });

    test("quotes executables that need it", () => {
        assert.strictEqual(quote("/usr/local/bin/box", "darwin"), "/usr/local/bin/box");
        assert.strictEqual(quote("C:\\CommandBox\\box.exe", "win32"), "C:\\CommandBox\\box.exe");
        assert.strictEqual(quote("/Users/me/Command Box/box", "darwin"), "'/Users/me/Command Box/box'");
        assert.strictEqual(quote("/Users/o'neil/box", "linux"), "'/Users/o'\\''neil/box'");
        assert.strictEqual(quote("C:\\Program Files\\box.exe", "win32"), '& "C:\\Program Files\\box.exe"');
    });
});
