// Prints Lucee's own parse tree (astFromString) for CFML source, for developers who build and test
// the CFML parser. The parser's conformance goldens are recorded with it.
//
// Usage:
//   node scripts/lucee-ast.mts --probe <code> [--mode tag|script]   print the AST JSON of the code
//   node scripts/lucee-ast.mts --goldens <dir>                      write <file>.lucee.json next to every
//                                                                   *.cfm, *.cfc and *.cfs under <dir>,
//                                                                   and <dir>/LUCEE_VERSION
//
// Needs Java (java and javac, any recent JDK). The first run downloads about 25 MB of jars into
// vendor/lucee/ (git-ignored) and the first start of Lucee takes a minute or two, because Lucee
// deploys its server folder (vendor/lucee/base). It runs one short-lived JVM, never CommandBox,
// and opens no port. See CONTRIBUTING.md ("Lucee parse trees").
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const ROOT = path.join(import.meta.dirname, "..");
export const LUCEE_DIR = path.join(ROOT, "vendor", "lucee");
export const LUCEE_VERSION = "7.1.2.195";

interface Hash {
    algorithm: "sha1" | "sha256";
    hex: string;
}

interface Jar {
    file: string;
    url: string;
    hash: Hash;
}

const MAVEN = "https://repo1.maven.org/maven2";

/** The SHA-1 is the one Maven Central publishes next to the jar (`<jar url>.sha1`); it is fixed here so a run needs no network when the jars are present. */
function mavenJar(group: string, artifact: string, version: string, sha1: string): Jar {
    const url = `${MAVEN}/${group.replaceAll(".", "/")}/${artifact}/${version}/${artifact}-${version}.jar`;
    return { file: `${artifact}-${version}.jar`, url, hash: { algorithm: "sha1", hex: sha1 } };
}

export const JARS: Jar[] = [
    {
        file: `lucee-light-${LUCEE_VERSION}.jar`,
        url: `https://cdn.lucee.org/lucee-light-${LUCEE_VERSION}.jar`,
        hash: { algorithm: "sha256", hex: "b8800b152df85f61118b6475d83b5dc552f26880843c3a4c2a70af4c44452f17" },
    },
    mavenJar("jakarta.servlet", "jakarta.servlet-api", "6.0.0", "abecc699286e65035ebba9844c03931357a6a963"),
    mavenJar("jakarta.servlet.jsp", "jakarta.servlet.jsp-api", "3.1.1", "47d30c6abf7ad834f21a0e45593bff25dbf7d7ee"),
    mavenJar("jakarta.el", "jakarta.el-api", "5.0.1", "6f46fb9143b18b7956806a657275fc41376d1a50"),
];

const SOURCE = path.join(import.meta.dirname, "lucee-ast", "AstDump.java");
const CLASSES = path.join(LUCEE_DIR, "classes");
const BASE = path.join(LUCEE_DIR, "base");
/** Source files the goldens are recorded for. */
const SOURCE_FILE = /\.(cfm|cfc|cfs)$/i;

function digest(data: Buffer, algorithm: "sha1" | "sha256"): string {
    return crypto.createHash(algorithm).update(data).digest("hex");
}

async function get(url: string): Promise<Response> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`GET ${url} failed: ${response.status} ${response.statusText}`);
    }

    return response;
}

/** Downloads each jar that is missing or fails its checksum, and fails unless the download matches. */
export async function ensureJars(): Promise<void> {
    fs.mkdirSync(LUCEE_DIR, { recursive: true });
    for (const jar of JARS) {
        const target = path.join(LUCEE_DIR, jar.file);
        const expected = jar.hash;
        if (fs.existsSync(target) && digest(fs.readFileSync(target), expected.algorithm) === expected.hex) {
            continue;
        }

        console.error(`Downloading ${jar.url}`);
        const data = Buffer.from(await (await get(jar.url)).arrayBuffer());
        const actual = digest(data, expected.algorithm);
        if (actual !== expected.hex) {
            throw new Error(`${jar.file}: ${expected.algorithm} is ${actual}, expected ${expected.hex}`);
        }

        fs.writeFileSync(target, data);
    }
}

function requireTool(tool: string): void {
    const result = spawnSync(tool, ["-version"], { encoding: "utf8" });
    if (result.error || result.status !== 0) {
        throw new Error(
            `"${tool}" was not found. Install a JDK (Java 17 or newer) and put java and javac on the PATH.`,
        );
    }
}

function classpath(): string {
    return [...JARS.map((jar) => path.join(LUCEE_DIR, jar.file)), CLASSES].join(path.delimiter);
}

/**
 * Compiles AstDump.java into vendor/lucee/classes when the class is missing or was compiled from another version of
 * the source. The SHA-256 of the source it was compiled from is kept next to the class: modification times aren't
 * enough, because copying vendor/ (for example into a new worktree) gives an old class a new time.
 */
export function ensureCompiled(): void {
    const classFile = path.join(CLASSES, "AstDump.class");
    const stamp = path.join(CLASSES, "AstDump.java.sha256");
    const sourceHash = digest(fs.readFileSync(SOURCE), "sha256");
    if (fs.existsSync(classFile) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === sourceHash) {
        return;
    }

    fs.mkdirSync(CLASSES, { recursive: true });
    const result = spawnSync("javac", ["-d", CLASSES, SOURCE], { encoding: "utf8" });
    if (result.status !== 0) {
        throw new Error(`javac failed:\n${result.stdout}${result.stderr}`);
    }

    fs.writeFileSync(stamp, sourceHash + "\n", "utf8");
}

export interface DumpResult {
    file: string;
    ast?: unknown;
    error?: string;
}

/** Runs AstDump on the files and returns one result per file. Lucee's own output is kept off stdout. */
export function dump(mode: "auto" | "tag" | "script", files: string[]): DumpResult[] {
    const args = [
        "-Dlucee.base.dir=" + BASE,
        "-Djava.awt.headless=true",
        "-cp",
        classpath(),
        "AstDump",
        mode,
        ...files,
    ];
    fs.mkdirSync(BASE, { recursive: true });
    const result = spawnSync("java", args, { encoding: "utf8", maxBuffer: 1 << 30 });
    if (result.error) {
        throw result.error;
    }

    const lines = result.stdout.split("\n").filter((line) => line.startsWith("{"));
    if (result.status !== 0 || lines.length !== files.length) {
        throw new Error(`Lucee failed (exit ${result.status}):\n${result.stderr}`);
    }

    return lines.map((line) => JSON.parse(line) as DumpResult);
}

/**
 * Returns the files whose result differs between two runs over the same files. The goldens are recorded twice, the
 * second time in reverse order in a new JVM, so a result that depends on the files parsed before it shows up here.
 */
export function differentResults(first: DumpResult[], second: DumpResult[]): string[] {
    const other = new Map(second.map((result) => [result.file, JSON.stringify(result)]));
    return first.filter((result) => other.get(result.file) !== JSON.stringify(result)).map((result) => result.file);
}

function findSources(dir: string): string[] {
    const found: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            found.push(...findSources(full));
        } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) {
            found.push(full);
        }
    }

    return found.sort();
}

async function prepare(): Promise<void> {
    requireTool("java");
    requireTool("javac");
    await ensureJars();
    ensureCompiled();
}

async function main(): Promise<void> {
    const { values } = parseArgs({
        options: {
            probe: { type: "string" },
            mode: { type: "string", default: "tag" },
            goldens: { type: "string" },
            pretty: { type: "boolean", default: false },
        },
    });

    if (values.probe !== undefined) {
        if (values.mode !== "tag" && values.mode !== "script") {
            throw new Error('--mode must be "tag" or "script"');
        }

        await prepare();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lucee-ast-"));
        try {
            const file = path.join(dir, "probe.txt");
            fs.writeFileSync(file, values.probe, "utf8");
            const [result] = dump(values.mode, [file]);
            if (result.error !== undefined) {
                console.error(`Lucee error: ${result.error}`);
                process.exitCode = 1;
            } else {
                console.log(JSON.stringify(result.ast, null, values.pretty ? 2 : undefined));
            }
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    } else if (values.goldens !== undefined) {
        const dir = path.resolve(values.goldens);
        const sources = findSources(dir);
        await prepare();
        const results = sources.length > 0 ? dump("auto", sources) : [];
        const changed = differentResults(results, sources.length > 0 ? dump("auto", sources.toReversed()) : []);
        if (changed.length > 0) {
            throw new Error(
                `Lucee parsed these files differently in a second run, in reverse order, so no goldens were written:\n${changed.join("\n")}`,
            );
        }

        for (const result of results) {
            const record = result.error === undefined ? { ast: result.ast } : { error: result.error };
            fs.writeFileSync(`${result.file}.lucee.json`, JSON.stringify(record, null, 2) + "\n", "utf8");
        }

        fs.writeFileSync(path.join(dir, "LUCEE_VERSION"), LUCEE_VERSION + "\n", "utf8");
        const failed = results.filter((result) => result.error !== undefined).length;
        console.error(`Wrote ${results.length} goldens (${failed} with an error) for Lucee ${LUCEE_VERSION}`);
    } else {
        throw new Error("Usage: lucee-ast.mts --probe <code> [--mode tag|script] | --goldens <dir>");
    }
}

if (import.meta.main) {
    main().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
