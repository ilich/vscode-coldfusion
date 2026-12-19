import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { displayVersion, isOlder, parseLuceeVersion, targetLuceeVersion } from "../docs/luceeVersion";

suite("Lucee version", () => {
    test("parseLuceeVersion", () => {
        assert.deepStrictEqual(parseLuceeVersion("6.2"), [6, 2]);
        assert.deepStrictEqual(parseLuceeVersion("6.2.1"), [6, 2, 1]);
        assert.deepStrictEqual(parseLuceeVersion("6.2.1+15"), [6, 2, 1, 15]);
        assert.deepStrictEqual(parseLuceeVersion("6.2.1.15"), [6, 2, 1, 15]);
        assert.deepStrictEqual(parseLuceeVersion("6.2.1-SNAPSHOT+15"), [6, 2, 1, 15]);
        for (const bad of ["be", "^6.2", "6.x", ""]) {
            assert.strictEqual(parseLuceeVersion(bad), undefined, bad);
        }
    });

    test("isOlder compares only as many parts as the target has", () => {
        assert.strictEqual(isOlder("6.2", "7.0.2.94"), true);
        assert.strictEqual(isOlder("7.0", "7.0.2.94"), false);
        assert.strictEqual(isOlder("7.0.1", "7.0.2.94"), true);
        assert.strictEqual(isOlder("7.1", "7.0.2.94"), false);
        assert.strictEqual(isOlder("6.2", "nonsense"), false);
    });

    test("displayVersion keeps at most three parts", () => {
        assert.strictEqual(displayVersion("7.0.2.94"), "7.0.2");
        assert.strictEqual(displayVersion("6.2"), "6.2");
    });

    suite("targetLuceeVersion", () => {
        let dir: string;
        setup(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), "lucee-version-"));
        });
        teardown(() => {
            fs.rmSync(dir, { recursive: true, force: true });
        });
        const target = (text: string) => {
            fs.writeFileSync(path.join(dir, "server.json"), text);
            return targetLuceeVersion(dir);
        };
        const engine = (cfengine: string) => target(JSON.stringify({ app: { cfengine } }));

        test("an exact Lucee version", () => {
            assert.strictEqual(engine("lucee@6.2.1+15"), "6.2.1+15");
        });

        test("latest Lucee when nothing usable is set", () => {
            assert.strictEqual(engine("lucee"), undefined);
            assert.strictEqual(engine("lucee@be"), undefined);
            assert.strictEqual(engine("lucee@^6.2"), undefined);
            assert.strictEqual(engine("adobe@2025"), undefined);
            assert.strictEqual(target("{}"), undefined);
            assert.strictEqual(target("{ not json"), undefined);
        });

        test("no server.json or no folder", () => {
            assert.strictEqual(targetLuceeVersion(dir), undefined);
            assert.strictEqual(targetLuceeVersion(undefined), undefined);
        });
    });
});
