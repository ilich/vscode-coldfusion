import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, test } from "node:test";
import type { DocsFile } from "../src/docs/docsFile.ts";
import { run } from "./sync-lucee-docs.mts";

describe("sync-lucee-docs docs target", () => {
    let tmp: string;

    /** Runs the tool against the fake export; every output goes to the temporary folder. */
    function sync(...args: string[]) {
        return run([
            "--docs",
            path.join(tmp, "export"),
            "--out",
            path.join(tmp, "snippets"),
            "--grammar",
            path.join(tmp, "cfml.tmLanguage"),
            "--docs-out",
            path.join(tmp, "lucee.json"),
            ...args,
        ]);
    }

    before(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sync-lucee-docs-test-"));
        const exportDir = path.join(tmp, "export");
        fs.mkdirSync(exportDir);
        const link = { lucee: { docs: "https://docs.lucee.org/x.html" } };
        fs.writeFileSync(
            path.join(exportDir, "abs.json"),
            JSON.stringify({ name: "abs", type: "function", description: "Absolute value.", engines: link }),
        );
        fs.writeFileSync(
            path.join(exportDir, "cfabort.json"),
            JSON.stringify({ name: "cfabort", type: "tag", body: "none", description: "Stops.", engines: link }),
        );
        fs.writeFileSync(
            path.join(exportDir, "core-base.tld"),
            "<taglib><tag><name>abort</name><body-content>empty</body-content></tag></taglib>",
        );
        fs.copyFileSync(
            path.join(import.meta.dirname, "..", "syntaxes", "cfml.tmLanguage"),
            path.join(tmp, "cfml.tmLanguage"),
        );
    });

    after(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test("--only docs writes only the docs file", () => {
        const result = sync("--only", "docs");
        assert.deepEqual(result.written, [path.join(tmp, "lucee.json")]);
        const file: DocsFile = JSON.parse(fs.readFileSync(path.join(tmp, "lucee.json"), "utf8"));
        assert.equal(file.functions.length, 1);
        assert.equal(file.tags.length, 1);
        assert.ok(!fs.existsSync(path.join(tmp, "snippets")));
    });

    test("without --only, writes snippets, docs and the grammar", () => {
        const result = sync();
        assert.ok(result.written.includes(path.join(tmp, "snippets", "functions.json")));
        assert.ok(result.written.includes(path.join(tmp, "snippets", "tags.json")));
        assert.ok(result.written.includes(path.join(tmp, "lucee.json")));
        assert.match(result.output, /Wrote .*lucee\.json/);
    });

    test("adds the tag syntax of the TLD to the docs file", () => {
        const result = sync("--only", "docs");
        assert.match(result.output, /1 with syntax from core-base\.tld/);
        const file: DocsFile = JSON.parse(fs.readFileSync(path.join(tmp, "lucee.json"), "utf8"));
        assert.equal(file.tags[0].tagSyntax?.bodyContent, "empty");
    });

    test("stops when the TLD is missing, and writes nothing, unless --no-tld is given", () => {
        const tld = path.join(tmp, "export", "core-base.tld");
        const saved = fs.readFileSync(tld);
        fs.rmSync(tld);
        fs.rmSync(path.join(tmp, "lucee.json"), { force: true });
        try {
            fs.rmSync(path.join(tmp, "snippets"), { recursive: true, force: true });
            assert.throws(() => sync(), /core-base\.tld is missing.*--no-tld/);
            assert.ok(!fs.existsSync(path.join(tmp, "lucee.json")));
            assert.ok(!fs.existsSync(path.join(tmp, "snippets")), "nothing is written");
            // Targets other than docs don't need it.
            assert.ok(sync("--only", "snippets").written.length > 0);
            const result = sync("--only", "docs", "--no-tld");
            assert.deepEqual(result.written, [path.join(tmp, "lucee.json")]);
            const file: DocsFile = JSON.parse(fs.readFileSync(path.join(tmp, "lucee.json"), "utf8"));
            assert.equal(file.tags[0].tagSyntax, undefined);
        } finally {
            fs.writeFileSync(tld, saved);
        }
    });

    test("rejects an unknown --only", () => {
        assert.throws(() => sync("--only", "nope"), /--only must be one of: snippets, grammar, docs/);
    });
});
