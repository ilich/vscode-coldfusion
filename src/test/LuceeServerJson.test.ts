import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { compareVersions, readServerJsonEngine, serverEngine, stableVersions } from "../lucee/serverJson";

suite("Lucee server.json", () => {
    let dir: string;

    setup(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "lucee-server-json-"));
    });

    teardown(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const write = (text: string) => fs.writeFileSync(path.join(dir, "server.json"), text);

    test("reads app.cfengine", () => {
        write('{ "name": "site", "app": { "cfengine": "lucee@6.2.9+4" } }');
        assert.deepStrictEqual(readServerJsonEngine(dir), { kind: "found", cfengine: "lucee@6.2.9+4" });
    });

    test("no server.json, no app.cfengine and invalid JSON", () => {
        assert.deepStrictEqual(readServerJsonEngine(dir), { kind: "none" });
        write('{ "web": { "http": { "port": 8080 } } }');
        assert.deepStrictEqual(readServerJsonEngine(dir), { kind: "found", cfengine: undefined });
        write("{ not json");
        assert.strictEqual(readServerJsonEngine(dir).kind, "invalid");
        write("[]");
        assert.strictEqual(readServerJsonEngine(dir).kind, "invalid");
    });

    test("compares versions", () => {
        assert.strictEqual(compareVersions("8.0.0+310", "8.0.0+310"), 0);
        assert.strictEqual(compareVersions("8.0.0.310", "8.0.0+310"), 0);
        assert.ok(compareVersions("6.2.9+4", "8.0.0+310")! < 0);
        assert.ok(compareVersions("8.0.0+300", "8.0.0+310")! < 0);
        assert.ok(compareVersions("8.0.0-SNAPSHOT+400", "8.0.0+310")! < 0);
        assert.ok(compareVersions("8.0.1-SNAPSHOT+165", "8.0.0+310")! > 0);
        assert.ok(compareVersions("9.0.0-ALPHA+1510", "8.0.0+310")! > 0);
        assert.strictEqual(compareVersions("5.4", "8.0.0+310"), undefined);
        assert.strictEqual(compareVersions("stable", "8.0.0+310"), undefined);
    });

    test("reads the engine", () => {
        assert.deepStrictEqual(serverEngine(undefined), { kind: "none" });
        assert.deepStrictEqual(serverEngine("lucee@8.0.0+310"), { kind: "lucee", version: "8.0.0+310" });
        assert.deepStrictEqual(serverEngine("Lucee@5.4"), { kind: "lucee", version: "5.4" });
        assert.deepStrictEqual(serverEngine("lucee"), { kind: "lucee", version: undefined });
        assert.deepStrictEqual(serverEngine("adobe@2025"), { kind: "other", cfengine: "adobe@2025" });
        assert.deepStrictEqual(serverEngine("lucee-light@6.2.9+4"), { kind: "other", cfengine: "lucee-light@6.2.9+4" });
    });

    test("keeps stable versions only, newest first, without duplicates", () => {
        assert.deepStrictEqual(
            stableVersions([
                "9.0.0-ALPHA+1510",
                "6.2.9+4",
                "8.0.1-SNAPSHOT+165",
                "8.0.0+304",
                "8.0.0+310",
                "7.2.0-BETA+13",
                "7.1.2+195",
                "8.0.0+310",
                "not a version",
            ]),
            ["8.0.0+310", "8.0.0+304", "7.1.2+195", "6.2.9+4"],
        );
    });
});
