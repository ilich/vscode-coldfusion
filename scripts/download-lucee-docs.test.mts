import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import * as zlib from "node:zlib";
import {
    describeSource,
    type DocsSource,
    extractDocs,
    readDocsSource,
    run,
    sha1,
    SOURCE_FILE,
} from "./download-lucee-docs.mts";
import { readZip } from "./zip.mts";

/** Builds a zip archive in memory. Entries are deflated unless `stored` is set. */
function makeZip(files: Record<string, string>, { stored = false, comment = "" } = {}): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const data = Buffer.from(content);
        const packed = stored ? data : zlib.deflateRawSync(data);
        const nameBytes = Buffer.from(name);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(stored ? 0 : 8, 8);
        local.writeUInt32LE(zlib.crc32(data), 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(stored ? 0 : 8, 10);
        central.writeUInt32LE(zlib.crc32(data), 16);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(offset, 42);

        locals.push(local, nameBytes, packed);
        centrals.push(central, nameBytes);
        offset += local.length + nameBytes.length + packed.length;
    }

    const directory = Buffer.concat(centrals);
    const commentBytes = Buffer.from(comment);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 8);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(commentBytes.length, 20);
    return Buffer.concat([...locals, directory, end, commentBytes]);
}

const asText = (entries: { name: string; data: Buffer }[]) =>
    Object.fromEntries(entries.map((e) => [e.name, e.data.toString("utf8")]));

describe("readZip", () => {
    test("reads deflated and stored entries", () => {
        const files = { "a.json": '{"name":"a"}', "dir/b.txt": "b".repeat(1000) };
        assert.deepEqual(asText(readZip(makeZip(files))), files);
        assert.deepEqual(asText(readZip(makeZip(files, { stored: true }))), files);
    });

    test("finds the central directory behind an archive comment", () => {
        assert.deepEqual(asText(readZip(makeZip({ "a.json": "{}" }, { comment: "built by test" }))), {
            "a.json": "{}",
        });
    });

    test("rejects data that isn't a zip archive", () => {
        assert.throws(() => readZip(Buffer.from("<html>404 Not Found</html>".repeat(5))), /Not a zip file/);
        assert.throws(() => readZip(Buffer.from("tiny")), /Not a zip file/);
    });

    test("rejects an entry whose CRC-32 doesn't match", () => {
        const zip = makeZip({ "a.json": "abc" }, { stored: true });
        zip[30 + "a.json".length] = "x".charCodeAt(0); // corrupt the first data byte
        assert.throws(() => readZip(zip), /a\.json failed its size or CRC-32 check/);
    });
});

describe("extractDocs and the CLI", () => {
    let tmp: string;
    let dir: string;
    const source: DocsSource = { url: "https://docs.lucee.org/lucee-docs-json.zip", sha1: "0123456789abcdef" };

    beforeEach(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lucee-docs-download-test-"));
        dir = path.join(tmp, "lucee-docs");
    });

    afterEach(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test("extracts only top-level JSON files, replacing what was there, and records the source", () => {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, "stale.json"), "{}");
        const zip = makeZip({
            "abs.json": '{"name":"abs"}',
            "cfquery.json": '{"name":"cfquery"}',
            "nested/evil.json": "{}",
            "../escape.json": "{}",
            ".hidden.json": "{}",
            "notes.txt": "",
        });

        assert.equal(extractDocs(zip, dir, source), 2);
        assert.deepEqual(fs.readdirSync(dir).sort(), [SOURCE_FILE, "abs.json", "cfquery.json"].sort());
        assert.equal(fs.readFileSync(path.join(dir, "abs.json"), "utf8"), '{"name":"abs"}');
        assert.deepEqual(readDocsSource(dir), source);
        assert.equal(fs.existsSync(path.join(tmp, "escape.json")), false);
    });

    test("refuses an archive without JSON docs and leaves the old docs in place", () => {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, "abs.json"), "{}");
        assert.throws(() => extractDocs(makeZip({ "docs/abs.md": "# Abs" }), dir, source), /no JSON docs/);
        assert.ok(fs.existsSync(path.join(dir, "abs.json")));
    });

    test("readDocsSource returns undefined when nothing was recorded", () => {
        assert.equal(readDocsSource(tmp), undefined);
    });

    test("describeSource names the archive, its date and a short SHA-1", () => {
        assert.equal(describeSource(source), "lucee-docs-json.zip, SHA-1 01234567");
        assert.equal(
            describeSource({ ...source, lastModified: "Tue, 08 Dec 2026 09:36:46 GMT" }),
            "lucee-docs-json.zip of Tue, 08 Dec 2026 09:36:46 GMT, SHA-1 01234567",
        );
    });

    test("--zip extracts a local archive instead of downloading", async () => {
        const zipFile = path.join(tmp, "lucee-docs-json.zip");
        const zip = makeZip({ "abs.json": "{}" });
        fs.writeFileSync(zipFile, zip);

        const output = await run(["--", "--zip", zipFile, "--dir", dir]);
        assert.match(output, /^Extracted 1 docs from lucee-docs-json\.zip, SHA-1 [0-9a-f]{8} into /);
        assert.deepEqual(readDocsSource(dir), { url: zipFile, sha1: sha1(zip) });
    });

    test("--zip with --tld writes both and records the TLD, without network", async () => {
        const zipFile = path.join(tmp, "lucee-docs-json.zip");
        const tldFile = path.join(tmp, "core-base.tld");
        const tld = Buffer.from("<taglib></taglib>");
        fs.writeFileSync(zipFile, makeZip({ "abs.json": "{}" }));
        fs.writeFileSync(tldFile, tld);

        const output = await run(["--zip", zipFile, "--tld", tldFile, "--dir", dir]);
        assert.match(output, /, core-base\.tld SHA-1 [0-9a-f]{8} into /);
        assert.deepEqual(fs.readFileSync(path.join(dir, "core-base.tld")), tld);
        assert.equal(readDocsSource(dir)?.tld?.sha1, sha1(tld));
        assert.ok(fs.existsSync(path.join(dir, "abs.json")));
    });

    test("rejects unknown options", async () => {
        await assert.rejects(run(["--out", dir]), /Unknown option '--out'/);
    });
});
