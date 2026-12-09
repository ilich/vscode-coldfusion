import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { DocBoxCommands, type DocBoxUi } from "../docbox/DocBoxCommands";
import { DEFAULT_SETTINGS, type DocBoxSettings } from "../docbox/settings";
import { FakeBox } from "./fakeBox";

class MemoryMemento implements vscode.Memento {
    private values = new Map<string, unknown>();
    public keys(): readonly string[] {
        return [...this.values.keys()];
    }
    public get<T>(key: string, defaultValue?: T): T | undefined {
        return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
    }
    public update(key: string, value: unknown): Thenable<void> {
        this.values.set(key, value);
        return Promise.resolve();
    }
}

interface Shown {
    kind: "info" | "warn" | "error";
    message: string;
    buttons: string[];
}

/** Records what the commands show and answers prompts from a queue of button labels. */
class FakeUi implements DocBoxUi {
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

suite("DocBox commands", () => {
    let box: FakeBox;
    let root: string;
    let folder: vscode.WorkspaceFolder;
    let ui: FakeUi;
    let settings: DocBoxSettings;
    let commands: DocBoxCommands;
    const output = vscode.window.createOutputChannel("DocBox test");

    suiteSetup(function () {
        if (process.platform === "win32") {
            this.skip();
        }
    });

    setup(() => {
        box = new FakeBox({ "docbox generate": { output: "Generated\n", writeIndex: true, requireOutputDir: true } });
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "docbox-commands-")));
        const dir = path.join(root, "my app");
        fs.mkdirSync(dir);
        folder = { uri: vscode.Uri.file(dir), name: "my app", index: 0 };
        ui = new FakeUi();
        settings = { ...DEFAULT_SETTINGS, boxPath: box.path };
        commands = new DocBoxCommands({ workspaceState: new MemoryMemento() }, output, ui, () => settings);
    });

    teardown(() => {
        box.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });

    const docsDir = () => path.join(folder.uri.fsPath, "docs");

    test("generates into a missing docs/ and offers to open it", async () => {
        ui.answers = ["Open Documentation"];
        assert.strictEqual(await commands.generate(folder), "generated");
        const [call] = box.calls();
        assert.deepStrictEqual(call.args.slice(0, 2), ["docbox", "generate"]);
        assert.strictEqual(call.cwd, folder.uri.fsPath);
        assert.deepStrictEqual(ui.shown, [
            { kind: "info", message: "DocBox documentation generated in docs.", buttons: ["Open Documentation"] },
        ]);
        assert.deepStrictEqual(ui.opened, [path.join(docsDir(), "index.html")]);
    });

    test("passes values with spaces and quotes exactly", async () => {
        settings.projectTitle = 'Bob\'s "API"';
        await commands.generate(folder);
        const args = box.calls()[0].args;
        assert.ok(args.includes('strategy-projectTitle=Bob\'s "API"'), JSON.stringify(args));
        assert.ok(args.includes(`source=${folder.uri.fsPath}`), JSON.stringify(args));
    });

    test("asks before generating into a folder with other files; Change Folder… opens the setting", async () => {
        fs.mkdirSync(docsDir());
        fs.writeFileSync(path.join(docsDir(), "ROADMAP.md"), "# Roadmap");
        ui.answers = ["Change Folder…"];
        assert.strictEqual(await commands.generate(folder), "cancelled");
        assert.deepStrictEqual(ui.shown[0], {
            kind: "warn",
            message: "`docs` already has files that DocBox didn't create. Generate into it anyway?",
            buttons: ["Generate", "Change Folder…"],
        });
        assert.deepStrictEqual(ui.settings, ["cfml.docbox.outputDir"]);
        assert.deepStrictEqual(box.calls(), []);
    });

    test("Generate goes ahead, and the next run into the same folder doesn't ask", async () => {
        fs.mkdirSync(docsDir());
        fs.writeFileSync(path.join(docsDir(), "ROADMAP.md"), "# Roadmap");
        ui.answers = ["Generate"];
        assert.strictEqual(await commands.generate(folder), "generated");
        ui.shown = [];
        assert.strictEqual(await commands.generate(folder), "generated");
        assert.ok(!ui.shown.some((s) => s.kind === "warn"));
        assert.strictEqual(box.calls().length, 2);
    });

    test("when DocBox isn't installed, offers to install it and then generates", async () => {
        box.reply({
            "docbox generate": [
                { output: '\x1b[1mCommand "docbox generate source=." cannot be resolved.\x1b[0m\n', exit: 1 },
                { writeIndex: true },
            ],
            "install commandbox-docbox": { output: "Installed\n" },
        });
        ui.answers = ["Install DocBox"];
        assert.strictEqual(await commands.generate(folder), "generated");
        assert.deepStrictEqual(ui.shown[0], {
            kind: "error",
            message: "DocBox isn't installed in CommandBox.",
            buttons: ["Install DocBox"],
        });
        assert.deepStrictEqual(
            box.calls().map((c) => c.args.slice(0, 2).join(" ")),
            ["docbox generate", "install commandbox-docbox", "docbox generate"],
        );
    });

    test("a missing box executable explains that DocBox needs CommandBox", async () => {
        settings.boxPath = path.join(root, "no-such-box");
        ui.answers = ["Install CommandBox"];
        assert.strictEqual(await commands.generate(folder), "failed");
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "error",
                message: "CommandBox (box) wasn't found. DocBox needs CommandBox.",
                buttons: ["Install CommandBox", "Set Path"],
            },
        ]);
        assert.deepStrictEqual(ui.opened, ["https://commandbox.ortusbooks.com/setup/installation"]);
    });

    test("Set Path opens the boxPath setting", async () => {
        settings.boxPath = path.join(root, "no-such-box");
        ui.answers = ["Set Path"];
        await commands.generate(folder);
        assert.deepStrictEqual(ui.settings, ["cfml.docbox.boxPath"]);
    });

    test("any other failure points to the output", async () => {
        box.reply({ "docbox generate": { output: "Boom\n", exit: 2 } });
        assert.strictEqual(await commands.generate(folder), "failed");
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "error",
                message: "DocBox generation failed. See the DocBox output for details.",
                buttons: ["Show Output"],
            },
        ]);
    });

    test("cancelling stops box and shows no success message", async () => {
        box.reply({ "docbox generate": { sleep: 30000 } });
        ui.cancelAfterMs = 200;
        assert.strictEqual(await commands.generate(folder), "cancelled");
        assert.deepStrictEqual(ui.shown, []);
    });

    test("JSON output offers to reveal the folder instead of opening it", async () => {
        settings.format = "JSON";
        await commands.generate(folder);
        assert.deepStrictEqual(ui.shown[0].buttons, ["Reveal in File Explorer"]);
    });

    test("install reports success", async () => {
        box.reply({ "install commandbox-docbox": { output: "ok\n" } });
        assert.strictEqual(await commands.install(folder), true);
        assert.deepStrictEqual(box.calls()[0].args, ["install", "commandbox-docbox"]);
        assert.deepStrictEqual(ui.shown, [{ kind: "info", message: "DocBox installed.", buttons: [] }]);
    });

    test("open opens index.html, or explains that there is none", async () => {
        await commands.open(folder);
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "error",
                message: "No HTML documentation found in docs. Run CFML: Generate DocBox Documentation first.",
                buttons: [],
            },
        ]);

        fs.mkdirSync(docsDir());
        fs.writeFileSync(path.join(docsDir(), "index.html"), "<html></html>");
        await commands.open(folder);
        assert.deepStrictEqual(ui.opened, [path.join(docsDir(), "index.html")]);
    });
});
