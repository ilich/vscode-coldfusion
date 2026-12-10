import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { DocBoxCommands } from "../docbox/DocBoxCommands";
import { DocsServer } from "../docbox/DocsServer";
import { DEFAULT_SETTINGS, type DocBoxSettings } from "../docbox/settings";
import { FakeBox } from "./fakeBox";
import { FakeUi } from "./fakeUi";

const BOX_MISSING =
    "CommandBox isn't installed, or `box` isn't on your PATH. DocBox runs in CommandBox: install CommandBox, restart VS Code, then try again.";

suite("DocBox commands", () => {
    let box: FakeBox;
    let root: string;
    let folder: vscode.WorkspaceFolder;
    let ui: FakeUi;
    let settings: DocBoxSettings;
    let commands: DocBoxCommands;
    let docsServer: DocsServer;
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
        docsServer = new DocsServer();
        commands = new DocBoxCommands(output, ui, () => settings, docsServer);
    });

    teardown(() => {
        docsServer.dispose();
        box.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });

    const docsDir = () => path.join(folder.uri.fsPath, "docs");

    /** The command opened index.html from the documentation server, which serves the file. */
    const assertServesIndex = async () => {
        assert.strictEqual(ui.opened.length, 1);
        assert.match(ui.opened[0], /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/);
        const response = await fetch(ui.opened[0]);
        assert.strictEqual(response.status, 200);
        assert.strictEqual(await response.text(), "<html></html>");
    };

    test("generates into a missing docs/ and offers to open it", async () => {
        ui.answers = ["Open Documentation"];
        assert.strictEqual(await commands.generate(folder), "generated");
        const [call] = box.calls();
        assert.deepStrictEqual(call.args.slice(0, 2), ["docbox", "generate"]);
        assert.strictEqual(call.cwd, folder.uri.fsPath);
        assert.deepStrictEqual(ui.shown, [
            { kind: "info", message: "DocBox documentation generated in docs.", buttons: ["Open Documentation"] },
        ]);
        await assertServesIndex();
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

    test("Generate goes ahead, and the next run into the same folder doesn't ask, because it has DocBox output", async () => {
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
            message: "DocBox isn't installed in CommandBox. Install it now? This runs `box install commandbox-docbox`.",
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
            { kind: "error", message: BOX_MISSING, buttons: ["Install CommandBox", "Set Path"] },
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

    test("install reports success and points to generating the documentation", async () => {
        box.reply({ "install commandbox-docbox": { output: "ok\n" } });
        assert.strictEqual(await commands.install(folder), true);
        assert.deepStrictEqual(box.calls()[0].args, ["install", "commandbox-docbox"]);
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "info",
                message: "DocBox installed. Run CFML: Generate DocBox Documentation to build your documentation.",
                buttons: ["Generate Documentation"],
            },
        ]);
    });

    test("install doesn't need a workspace folder: DocBox installs into CommandBox itself", async () => {
        box.reply({ "install commandbox-docbox": { output: "ok\n" } });
        assert.strictEqual(await commands.install(), true);
        assert.strictEqual(box.calls()[0].cwd, fs.realpathSync(os.homedir()));
    });

    test("install without CommandBox says to install CommandBox", async () => {
        settings.boxPath = path.join(root, "no-such-box");
        assert.strictEqual(await commands.install(folder), false);
        assert.deepStrictEqual(ui.shown, [
            { kind: "error", message: BOX_MISSING, buttons: ["Install CommandBox", "Set Path"] },
        ]);
    });

    test("a folder with only hidden files, such as .DS_Store, doesn't ask", async () => {
        fs.mkdirSync(docsDir());
        fs.writeFileSync(path.join(docsDir(), ".DS_Store"), "");
        assert.strictEqual(await commands.generate(folder), "generated");
        assert.ok(!ui.shown.some((s) => s.kind === "warn"));
    });

    test("a folder that already has DocBox output doesn't ask, even in a fresh clone", async () => {
        fs.mkdirSync(docsDir());
        fs.writeFileSync(path.join(docsDir(), "overview-summary.html"), "<html></html>");
        fs.writeFileSync(path.join(docsDir(), "ROADMAP.md"), "# Roadmap");
        assert.strictEqual(await commands.generate(folder), "generated");
        assert.ok(!ui.shown.some((s) => s.kind === "warn"));
    });

    test("an output path that is a file is explained, and box doesn't run", async () => {
        fs.writeFileSync(docsDir(), "not a folder");
        ui.answers = ["Change Folder…"];
        assert.strictEqual(await commands.generate(folder), "failed");
        assert.deepStrictEqual(ui.shown, [
            {
                kind: "error",
                message: "`docs` is a file, not a folder. Choose another folder for the documentation.",
                buttons: ["Change Folder…"],
            },
        ]);
        assert.deepStrictEqual(ui.settings, ["cfml.docbox.outputDir"]);
        assert.deepStrictEqual(box.calls(), []);
    });

    test("a docs folder created for a run that fails or is cancelled is removed again", async () => {
        settings.boxPath = path.join(root, "no-such-box");
        await commands.generate(folder);
        assert.strictEqual(fs.existsSync(docsDir()), false);

        settings.boxPath = box.path;
        box.reply({ "docbox generate": { sleep: 30000 } });
        ui.cancelAfterMs = 200;
        assert.strictEqual(await commands.generate(folder), "cancelled");
        assert.strictEqual(fs.existsSync(docsDir()), false);
    });

    test("an existing docs folder is kept when a run fails", async () => {
        fs.mkdirSync(docsDir());
        box.reply({ "docbox generate": { output: "Boom\n", exit: 2 } });
        await commands.generate(folder);
        assert.strictEqual(fs.existsSync(docsDir()), true);
    });

    test("the documentation server starts only when the user opens the documentation", async () => {
        // Generating without choosing Open Documentation doesn't start it.
        assert.strictEqual(await commands.generate(folder), "generated");
        assert.deepStrictEqual(ui.shown[0].buttons, ["Open Documentation"]);
        assert.strictEqual(docsServer.serving, 0);
        assert.deepStrictEqual(ui.opened, []);

        // Nor does generating JSON or XMI, which aren't opened in a browser.
        settings.format = "JSON";
        await commands.generate(folder);
        assert.strictEqual(docsServer.serving, 0);
        settings.format = "HTML";

        // Choosing Open Documentation starts it.
        ui.answers = ["Open Documentation"];
        await commands.generate(folder);
        assert.strictEqual(docsServer.serving, 1);
    });

    test("open opens index.html, or explains that there is none", async () => {
        await commands.open(folder);
        assert.strictEqual(docsServer.serving, 0, "no server without documentation to show");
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
        await assertServesIndex();
    });

    test("open serves the documentation on the configured port, and offers to change a port in use", async () => {
        fs.mkdirSync(docsDir());
        fs.writeFileSync(path.join(docsDir(), "index.html"), "<html></html>");
        const blocker = new DocsServer();
        try {
            const taken = Number(new URL(await blocker.url(root, 0)).port);
            settings.serverPort = taken;
            ui.answers = ["Change Port…"];
            await commands.open(folder);
            assert.deepStrictEqual(ui.opened, []);
            assert.deepStrictEqual(ui.shown[0], {
                kind: "error",
                message: `Port ${taken} is already in use, so the DocBox documentation can't be served. Choose another port, or 0 for any free port.`,
                buttons: ["Change Port…"],
            });
            assert.deepStrictEqual(ui.settings, ["cfml.docbox.serverPort"]);

            blocker.dispose();
            await new Promise((resolve) => setTimeout(resolve, 50));
            await commands.open(folder);
            assert.deepStrictEqual(ui.opened, [`http://127.0.0.1:${taken}/index.html`]);
        } finally {
            blocker.dispose();
        }
    });
});
