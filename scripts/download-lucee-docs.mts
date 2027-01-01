// Downloads the Lucee docs JSON export (the tag and function reference in the cfdocs JSON format)
// from https://docs.lucee.org/lucee-docs-json.zip, checks it against the SHA-1 Lucee publishes next
// to it, and extracts it into vendor/lucee-docs/ (git-ignored) for sync-lucee-docs.mts.
//
// It also fetches Lucee's core-base.tld (the core tag library, pinned to a commit) into the same folder, for
// the per-tag syntax facts in the docs file.
//
// Usage: node scripts/download-lucee-docs.mts [--dir <dir>] [--zip <file>] [--tld <file>]
// See CONTRIBUTING.md ("Syncing with the Lucee docs").
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { readZip } from "./zip.mts";

const ROOT = path.join(import.meta.dirname, "..");
export const LUCEE_DOCS_URL = "https://docs.lucee.org/lucee-docs-json.zip";
export const LUCEE_DOCS_SHA1_URL = "https://docs.lucee.org/lucee-docs-json.sha1";
/** Where the docs are extracted by default, and where sync-lucee-docs.mts reads them. */
export const DEFAULT_DOCS_DIR = path.join(ROOT, "vendor", "lucee-docs");
/** Written next to the extracted docs: where they came from, for the sync output and commit message. */
export const SOURCE_FILE = ".source.json";

/** Pinned, so the tag data only changes when this commit does. */
export const LUCEE_TLD_URL =
    "https://raw.githubusercontent.com/lucee/Lucee/9276b4487bb16f2d8743f16e4cc470e66ed19ba1/core/src/main/java/resource/tld/core-base.tld";
/** The TLD's file name in the docs folder. */
export const TLD_FILE = "core-base.tld";

export interface DocsSource {
    url: string;
    sha1: string;
    /** The archive's Last-Modified header, when the server sent one. */
    lastModified?: string;
    /** The core-base.tld saved next to the docs, when there is one. */
    tld?: { url: string; sha1: string };
}

/** Only flat `name.json` entries are extracted, so an archive can't write outside the target directory. */
const DOC_ENTRY = /^[\w.-]+\.json$/;

/**
 * Replaces the contents of `dir` with the `*.json` entries of the zip, plus a SOURCE_FILE describing it.
 * Returns the number of docs extracted.
 */
export function extractDocs(zip: Buffer, dir: string, source: DocsSource): number {
    const docs = readZip(zip).filter((entry) => DOC_ENTRY.test(entry.name) && !entry.name.startsWith("."));
    if (docs.length === 0) {
        throw new Error("The archive has no JSON docs at its top level. Has the Lucee docs export changed format?");
    }

    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const entry of docs) {
        fs.writeFileSync(path.join(dir, entry.name), entry.data);
    }

    fs.writeFileSync(path.join(dir, SOURCE_FILE), JSON.stringify(source, null, 4) + "\n", "utf8");
    return docs.length;
}

/** Saves core-base.tld into `dir` (after extractDocs, which clears it) and records it in the SOURCE_FILE. */
export function saveTld(tld: Buffer, dir: string, url: string): DocsSource {
    const source = readDocsSource(dir);
    if (!source) {
        throw new Error(`No docs were extracted into ${dir}, so the TLD has no source to be recorded in.`);
    }

    fs.writeFileSync(path.join(dir, TLD_FILE), tld);
    source.tld = { url, sha1: sha1(tld) };
    fs.writeFileSync(path.join(dir, SOURCE_FILE), JSON.stringify(source, null, 4) + "\n", "utf8");
    return source;
}

/** Reads the SOURCE_FILE that extractDocs wrote, if any. */
export function readDocsSource(dir: string): DocsSource | undefined {
    const file = path.join(dir, SOURCE_FILE);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
}

/** "lucee-docs-json.zip of Tue, 08 Dec 2026 09:36:46 GMT, SHA-1 fab5c15a" */
export function describeSource(source: DocsSource): string {
    const date = source.lastModified ? ` of ${source.lastModified}` : "";
    const tld = source.tld ? `, ${TLD_FILE} SHA-1 ${source.tld.sha1.slice(0, 8)}` : "";
    return `${path.posix.basename(source.url)}${date}, SHA-1 ${source.sha1.slice(0, 8)}${tld}`;
}

export function sha1(data: Buffer): string {
    return crypto.createHash("sha1").update(data).digest("hex");
}

async function get(url: string): Promise<Response> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`GET ${url} failed: ${response.status} ${response.statusText}`);
    }

    return response;
}

/** Downloads the archive and its published SHA-1, and fails unless they match. */
export async function downloadDocs(): Promise<{ zip: Buffer; source: DocsSource }> {
    const [zipResponse, sha1Response] = await Promise.all([get(LUCEE_DOCS_URL), get(LUCEE_DOCS_SHA1_URL)]);
    const zip = Buffer.from(await zipResponse.arrayBuffer());
    // The .sha1 file may be just the hash, or "hash  file name" as written by sha1sum.
    const expected = (await sha1Response.text()).trim().split(/\s+/)[0].toLowerCase();
    const actual = sha1(zip);
    if (actual !== expected) {
        throw new Error(`SHA-1 mismatch for ${LUCEE_DOCS_URL}: expected ${expected}, got ${actual}.`);
    }

    const lastModified = zipResponse.headers.get("last-modified") ?? undefined;
    return { zip, source: { url: LUCEE_DOCS_URL, sha1: actual, lastModified } };
}

/** Downloads core-base.tld. */
export async function downloadTld(): Promise<Buffer> {
    return Buffer.from(await (await get(LUCEE_TLD_URL)).arrayBuffer());
}

export async function run(argv: string[]): Promise<string> {
    const { values } = parseArgs({
        // `pnpm run download:lucee-docs -- --dir x` passes the `--` through; this tool takes no positionals.
        args: argv.filter((arg) => arg !== "--"),
        options: {
            dir: { type: "string", default: DEFAULT_DOCS_DIR },
            zip: { type: "string" },
            tld: { type: "string" },
        },
        strict: true,
    });

    let zip: Buffer;
    let source: DocsSource;
    if (values.zip !== undefined) {
        zip = fs.readFileSync(values.zip);
        source = { url: path.resolve(values.zip), sha1: sha1(zip) };
    } else {
        ({ zip, source } = await downloadDocs());
    }

    const count = extractDocs(zip, values.dir, source);
    // Without --tld, --zip stays offline and leaves the TLD out.
    if (values.tld !== undefined) {
        saveTld(fs.readFileSync(values.tld), values.dir, path.resolve(values.tld));
    } else if (values.zip === undefined) {
        saveTld(await downloadTld(), values.dir, LUCEE_TLD_URL);
    }

    source = readDocsSource(values.dir) ?? source;
    return `Extracted ${count} docs from ${describeSource(source)} into ${path.relative(process.cwd(), values.dir) || "."}`;
}

if (import.meta.main) {
    try {
        console.log(await run(process.argv.slice(2)));
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
