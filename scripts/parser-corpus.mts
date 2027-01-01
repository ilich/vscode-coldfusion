// Runs the CFML parser over a corpus of open-source CFML projects (scripts/parser-corpus.json),
// to find crashes, broken invariants, false errors and slow files on real code.
//
// Usage (after `tsc -p ./`; `pnpm run corpus:parser` does both):
//   node scripts/parser-corpus.mts [--fetch] [--only <name>] [--examples <n>] [--grep <text>]
//
//   --fetch           clone or update every listed repository into vendor/corpus/<name> (shallow,
//                     sparse where `paths` is given, at the pinned commit); without it the script
//                     parses what is already there
//   --only <name>     only that repository (may be repeated)
//   --examples <n>    locations to print for each of the 20 most common errors (default 2)
//   --grep <text>     also print every error whose message contains <text>, with its location
//
// Prints the files per repository, exceptions, invariant failures, files with errors, the 20 most
// common error messages and the slowest files. Exits with 1 when there is an exception or an
// invariant failure. Nothing fetched is committed (vendor/corpus/ is git-ignored) and the unit
// tests never read it. The fetched code is only read, never run.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { ROOT, loadInvariantCheck, loadParser, luceeTags } from "./parser-runtime.mts";
import type { ParseResult } from "./parser-runtime.mts";

interface Repository {
    name: string;
    repo: string;
    commit: string;
    paths?: string[];
    license: string;
}

export const CORPUS_DIR = path.join(ROOT, "vendor", "corpus");
const EXTENSIONS = new Set([".cfm", ".cfml", ".cfc", ".cfs"]);

function readList(): Repository[] {
    const file = path.join(import.meta.dirname, "parser-corpus.json");
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { repositories: Repository[] }).repositories;
}

function git(args: string[], cwd?: string): string {
    const run = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (run.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${run.stderr.trim()}`);
    }
    return run.stdout.trim();
}

function headOf(dir: string): string | undefined {
    if (!fs.existsSync(path.join(dir, ".git"))) {
        return undefined;
    }
    const run = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" });
    return run.status === 0 ? run.stdout.trim() : undefined;
}

/** A shallow, blob-less fetch of the pinned commit; sparse when the entry lists paths. */
function fetchRepository(repo: Repository): void {
    const dir = path.join(CORPUS_DIR, repo.name);
    if (headOf(dir) === repo.commit) {
        console.log(`${repo.name}: at ${repo.commit.slice(0, 10)}`);
        return;
    }
    console.log(`${repo.name}: fetching ${repo.repo} at ${repo.commit.slice(0, 10)}…`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    git(["init", "--quiet"], dir);
    git(["remote", "add", "origin", `https://github.com/${repo.repo}.git`], dir);
    if (repo.paths) {
        git(["sparse-checkout", "set", ...repo.paths], dir);
    }
    git(["fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", repo.commit], dir);
    git(["-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD"], dir);
}

/** The CFML files under `dir`, sorted; symbolic links and `.git` are skipped. */
function cfmlFiles(dir: string): string[] {
    const found: string[] = [];
    const visit = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory() && entry.name !== ".git") {
                visit(full);
            } else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
                found.push(full);
            }
        }
    };
    visit(dir);
    return found.sort();
}

interface FileResult {
    file: string;
    lines: number;
    ms: number;
    errors: number;
}

function main(): void {
    const { values } = parseArgs({
        options: {
            fetch: { type: "boolean", default: false },
            only: { type: "string", multiple: true },
            examples: { type: "string", default: "2" },
            grep: { type: "string" },
        },
    });
    const examples = Math.max(0, Number.parseInt(values.examples, 10) || 0);
    const repositories = readList().filter((r) => !values.only || values.only.includes(r.name));
    if (values.fetch) {
        for (const repo of repositories) {
            fetchRepository(repo);
        }
    }

    const parser = loadParser();
    const options = { tags: luceeTags(parser) };
    const checkInvariants = loadInvariantCheck();

    const exceptions: string[] = [];
    const invariantFailures: string[] = [];
    const messages = new Map<string, { count: number; files: Set<string>; at: string[] }>();
    const grepped: string[] = [];
    const files: FileResult[] = [];
    let missing = 0;

    console.log("\nRepositories:");
    for (const repo of repositories) {
        const dir = path.join(CORPUS_DIR, repo.name);
        const head = headOf(dir);
        if (head === undefined) {
            console.log(`  ${repo.name.padEnd(18)} not fetched (run with --fetch)`);
            missing++;
            continue;
        }
        const list = cfmlFiles(dir);
        let withErrors = 0;
        for (const file of list) {
            const relative = path.relative(CORPUS_DIR, file);
            const text = fs.readFileSync(file, "utf8");
            const kind = parser.sourceKindFor(file, text);
            let result: ParseResult;
            const start = performance.now();
            try {
                result = parser.parse(text, kind, options);
            } catch (error) {
                exceptions.push(`${relative}: threw ${String(error)}`);
                continue;
            }
            const ms = performance.now() - start;
            if (result.crashed !== undefined) {
                exceptions.push(`${relative}: ${result.crashed}`);
                continue;
            }
            try {
                checkInvariants(result);
            } catch (error) {
                invariantFailures.push(`${relative}: ${error instanceof Error ? error.message : String(error)}`);
            }
            files.push({ file: relative, lines: result.lineIndex.lineCount, ms, errors: result.errors.length });
            if (result.errors.length > 0) {
                withErrors++;
            }
            for (const error of result.errors) {
                const key = `${error.code}: ${error.message}`;
                const entry = messages.get(key) ?? { count: 0, files: new Set<string>(), at: [] };
                entry.count++;
                entry.files.add(relative);
                const position = result.lineIndex.positionAt(error.start);
                const where = `${relative}:${position.line + 1}:${position.character + 1}`;
                if (entry.at.length < examples && !entry.at.some((a) => a.startsWith(`${relative}:`))) {
                    entry.at.push(`${where} ${JSON.stringify(text.slice(error.start, error.start + 60))}`);
                }
                messages.set(key, entry);
                if (values.grep !== undefined && error.message.includes(values.grep)) {
                    grepped.push(`${where} ${key} ${JSON.stringify(text.slice(error.start, error.start + 80))}`);
                }
            }
        }
        console.log(
            `  ${repo.name.padEnd(18)} ${repo.repo} @ ${head.slice(0, 10)} (${repo.license}): ${list.length} files, ${withErrors} with errors`,
        );
    }

    const total = files.length;
    const withErrors = files.filter((f) => f.errors > 0).length;
    const lines = files.reduce((sum, f) => sum + f.lines, 0);
    const ms = files.reduce((sum, f) => sum + f.ms, 0);
    console.log(
        `\nFiles: ${total.toLocaleString("en")} (${lines.toLocaleString("en")} lines, parsed in ${Math.round(ms).toLocaleString("en")} ms)`,
    );
    console.log(`Exceptions: ${exceptions.length}`);
    for (const e of exceptions) {
        console.log(`  ${e}`);
    }
    console.log(`Invariant failures: ${invariantFailures.length}`);
    for (const e of invariantFailures) {
        console.log(`  ${e}`);
    }
    console.log(
        `Files with errors: ${withErrors} (${total > 0 ? ((100 * withErrors) / total).toFixed(1) : "0"}%), ${files.reduce((s, f) => s + f.errors, 0)} errors`,
    );

    console.log("\nThe 20 most common errors (count, files):");
    const top = [...messages.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 20);
    for (const [key, entry] of top) {
        console.log(`  ${String(entry.count).padStart(5)} ${String(entry.files.size).padStart(5)}  ${key}`);
        for (const at of entry.at) {
            console.log(`               ${at}`);
        }
    }

    // A file's budget grows with its size, at the rate of the 20,000-line target.
    const budget = (f: FileResult) => Math.max(20, f.lines / 100);
    const slow = files.filter((f) => f.ms >= budget(f));
    console.log(`\nThe slowest files (${slow.length} over the target for their size):`);
    for (const f of [...files].sort((a, b) => b.ms - a.ms).slice(0, 10)) {
        console.log(`  ${f.ms.toFixed(1).padStart(8)} ms ${String(f.lines).padStart(7)} lines  ${f.file}`);
    }

    if (grepped.length > 0) {
        console.log(`\nErrors containing ${JSON.stringify(values.grep)}:`);
        for (const g of grepped) {
            console.log(`  ${g}`);
        }
    }
    if (missing > 0) {
        console.log(`\n${missing} repositories are not fetched.`);
    }
    if (exceptions.length > 0 || invariantFailures.length > 0) {
        process.exitCode = 1;
    }
}

main();
