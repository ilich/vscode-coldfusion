import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { isDocBoxMissing, killCommand, runBox, stopAllBox, stripAnsi } from "../docbox/runBox";
import {
    DEFAULT_EXCLUDES,
    DEFAULT_SETTINGS,
    type DocBoxSettings,
    generateArgs,
    outputLocation,
    readSettings,
} from "../docbox/settings";
import { FakeBox } from "./fakeBox";

const doubled = (value: string) => value.replaceAll("\\", "\\\\");
const MISSING = '\x1b[38;5;9m\x1b[1mCommand "docbox generate source=." cannot be resolved.\x1b[0m';

suite("DocBox settings and arguments", () => {
    test("the defaults in package.json match DEFAULT_SETTINGS", () => {
        const folder = { uri: vscode.Uri.file(os.tmpdir()), name: "tmp", index: 0 };
        assert.deepStrictEqual(readSettings(folder), DEFAULT_SETTINGS);
    });

    test("default arguments document the whole folder as HTML into docs/", () => {
        assert.deepStrictEqual(generateArgs(DEFAULT_SETTINGS, "/w/my-app"), [
            "docbox",
            "generate",
            "source=/w/my-app",
            "mapping=my-app",
            "excludes=" + doubled(DEFAULT_EXCLUDES),
            "strategy=docbox.strategy.api.HTMLAPIStrategy",
            "strategy-outputDir=/w/my-app/docs",
            "strategy-projectTitle=my-app",
        ]);
    });

    test("an empty mapping is the source folder's name; explicit values are used as given", () => {
        const args = generateArgs({ ...DEFAULT_SETTINGS, source: "src/models" }, "/w/app");
        assert.ok(args.includes("source=/w/app/src/models"));
        assert.ok(args.includes("mapping=models"));

        const custom = generateArgs({ ...DEFAULT_SETTINGS, mapping: "app.models", projectTitle: "My API" }, "/w/app");
        assert.ok(custom.includes("mapping=app.models"));
        assert.ok(custom.includes("strategy-projectTitle=My API"));
    });

    test("JSON uses its strategy and an output folder", () => {
        const args = generateArgs({ ...DEFAULT_SETTINGS, format: "JSON" }, "/w/app");
        assert.ok(args.includes("strategy=docbox.strategy.json.JSONAPIStrategy"));
        assert.ok(args.includes("strategy-outputDir=/w/app/docs"));
    });

    test("XMI writes one docbox.uml file instead of a folder", () => {
        const settings: DocBoxSettings = { ...DEFAULT_SETTINGS, format: "XMI" };
        const args = generateArgs(settings, "/w/app");
        assert.ok(args.includes("strategy=docbox.strategy.uml2tools.XMIStrategy"));
        assert.ok(args.includes("strategy-outputFile=/w/app/docs/docbox.uml"));
        assert.ok(!args.some((a) => a.startsWith("strategy-outputDir=")));
        assert.deepStrictEqual(outputLocation(settings, "/w/app"), {
            dir: "/w/app/docs",
            file: "/w/app/docs/docbox.uml",
        });
    });

    test("absolute source and output folders are used as they are", () => {
        const args = generateArgs({ ...DEFAULT_SETTINGS, source: "/src/models", outputDir: "/out/api" }, "/w/app");
        assert.ok(args.includes("source=/src/models"));
        assert.ok(args.includes("strategy-outputDir=/out/api"));
    });

    test("values keep spaces and quotes, and backslashes are doubled for box", () => {
        const args = generateArgs({ ...DEFAULT_SETTINGS, projectTitle: 'a\\b "c"' }, "/w/app");
        assert.ok(args.includes('strategy-projectTitle=a\\\\b "c"'));
    });

    test("an empty excludes setting leaves the argument out", () => {
        assert.ok(
            !generateArgs({ ...DEFAULT_SETTINGS, excludes: "" }, "/w/app").some((a) => a.startsWith("excludes=")),
        );
    });

    test("the default excludes skip test and dependency folders but not similar names", () => {
        const excludes = new RegExp(DEFAULT_EXCLUDES);
        for (const skipped of [
            "/w/app/tests/specs/A.cfc",
            "app.tests.A",
            "/w/app/testbox/x.cfc",
            "/w/app/modules/qb/x.cfc",
        ]) {
            assert.ok(excludes.test(skipped), skipped);
        }
        for (const kept of ["/w/app/models/User.cfc", "/w/app/modules_app/api/x.cfc", "app.contests.Entry"]) {
            assert.ok(!excludes.test(kept), kept);
        }
    });
});

suite("DocBox runBox", () => {
    let box: FakeBox;
    let cwd: string;

    suiteSetup(function () {
        if (process.platform === "win32") {
            this.skip();
        }
    });

    setup(() => {
        box = new FakeBox();
        cwd = fs.mkdtempSync(path.join(os.tmpdir(), "docbox-cwd-"));
    });

    teardown(() => {
        box.dispose();
        fs.rmSync(cwd, { recursive: true, force: true });
    });

    test("stripAnsi removes color codes", () => {
        assert.strictEqual(stripAnsi(MISSING), 'Command "docbox generate source=." cannot be resolved.');
    });

    test("isDocBoxMissing recognizes CommandBox's unknown-command message", () => {
        assert.strictEqual(isDocBoxMissing(MISSING), true);
        assert.strictEqual(isDocBoxMissing("Generated 12 classes"), false);
    });

    test("isDocBoxMissing works when a value in the echoed command has quotes", () => {
        assert.strictEqual(
            isDocBoxMissing(
                'Command "docbox generate strategy-projectTitle=Bob\'s "API" source=." cannot be resolved.',
            ),
            true,
        );
    });

    test("characters and color codes split across output chunks come out whole", async () => {
        const hex = (text: string | Buffer) => Buffer.from(text).toString("hex");
        const cafe = Buffer.from("café");
        box.reply({
            default: {
                chunks: [
                    hex(cafe.subarray(0, 4)),
                    hex(Buffer.concat([cafe.subarray(4), Buffer.from(" \x1b[1")])),
                    hex("mX\x1b[0m\n"),
                ],
            },
        });
        const chunks: string[] = [];
        const result = await runBox(box.path, [], cwd, (text) => chunks.push(text));
        assert.strictEqual(result.output, "café X\n");
        assert.strictEqual(chunks.join(""), "café X\n");
    });

    test("stopAllBox stops every running box, as when the window closes", async () => {
        box.reply({ default: { sleep: 30000 } });
        const started = Date.now();
        const running = runBox(box.path, [], cwd, () => undefined);
        setTimeout(stopAllBox, 200);
        const result = await running;
        assert.strictEqual(result.cancelled, true);
        assert.ok(Date.now() - started < 5000);
    });

    test("runs box with the arguments as given, in the folder, and streams stripped output", async () => {
        box.reply({ default: { output: "\x1b[1mHello\x1b[0m\n", exit: 3 } });
        const chunks: string[] = [];
        const args = ["docbox", "generate", 'strategy-projectTitle=Bob\'s "API"', "source=/a b/c"];
        const result = await runBox(box.path, args, cwd, (text) => chunks.push(text));
        assert.strictEqual(result.exitCode, 3);
        assert.strictEqual(result.notFound, false);
        assert.strictEqual(result.cancelled, false);
        assert.strictEqual(chunks.join(""), "Hello\n");
        assert.strictEqual(result.output, "Hello\n");
        assert.deepStrictEqual(box.calls(), [{ args, cwd: fs.realpathSync(cwd) }]);
    });

    test("long output doesn't block", async () => {
        box.reply({ default: { lines: 5000 } });
        const result = await runBox(box.path, [], cwd, () => undefined);
        assert.strictEqual(result.exitCode, 0);
        assert.ok(result.output.includes("line 4999\n"));
    });

    test("a missing executable is reported as not found", async () => {
        const result = await runBox(path.join(cwd, "definitely-not-a-real-box"), [], cwd, () => undefined);
        assert.strictEqual(result.notFound, true);
    });

    test("a box path that can't be started is reported as not found, with the reason in the output", async () => {
        for (const boxPath of ["", cwd]) {
            const chunks: string[] = [];
            const result = await runBox(boxPath, [], cwd, (text) => chunks.push(text));
            assert.strictEqual(result.notFound, true, JSON.stringify(boxPath));
            assert.notStrictEqual(chunks.join("").trim(), "", JSON.stringify(boxPath));
        }
    });

    test("on Windows, cancelling kills the whole process tree with taskkill", () => {
        assert.deepStrictEqual(killCommand("win32", 42), ["taskkill", ["/pid", "42", "/T", "/F"]]);
        assert.strictEqual(killCommand("darwin", 42), undefined);
    });

    test("cancelling kills the process", async () => {
        box.reply({ default: { sleep: 30000 } });
        const source = new vscode.CancellationTokenSource();
        const started = Date.now();
        setTimeout(() => source.cancel(), 200);
        const result = await runBox(box.path, [], cwd, () => undefined, source.token);
        assert.strictEqual(result.cancelled, true);
        assert.ok(Date.now() - started < 5000);
    });
});
