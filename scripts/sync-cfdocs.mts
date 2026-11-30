// Syncs the extension with cfdocs (https://github.com/foundeo/cfdocs), by default the vendor/cfdocs submodule:
//   - resources/snippets/functions.json and tags.json (function and tag snippets)
//   - the tag-name list in syntaxes/cfml.tmLanguage (tag-name highlighting)
//
// Usage: node scripts/sync-cfdocs.mts [--cfdocs <dir>] [--only snippets|grammar]
//                                     [--out <dir>] [--grammar <file>] [--tags]
// See CONTRIBUTING.md ("Syncing with cfdocs").
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import {
    buildSnippets,
    diffTagPatterns,
    grammarTags,
    loadCfDocs,
    tagNamePattern,
    updateGrammarTags,
} from "./cfdocs.mts";

const ROOT = path.join(import.meta.dirname, "..");
/** The cfdocs checkout read by default: the vendor/cfdocs git submodule. */
export const DEFAULT_CFDOCS = path.join(ROOT, "vendor", "cfdocs");
const TARGETS = ["snippets", "grammar"] as const;
type Target = (typeof TARGETS)[number];

export interface RunResult {
    /** Files written. Snippet files are always rewritten; the grammar only when its tag list changed. */
    written: string[];
    /** Text for stdout. */
    output: string;
}

export function run(argv: string[]): RunResult {
    const { values } = parseArgs({
        // `pnpm run snippets -- --cfdocs x` passes the `--` through (after any options already in
        // the script). This tool takes no positional arguments, so drop it.
        args: argv.filter((arg) => arg !== "--"),
        options: {
            cfdocs: { type: "string", default: DEFAULT_CFDOCS },
            only: { type: "string" },
            out: { type: "string", default: path.join(ROOT, "resources", "snippets") },
            grammar: { type: "string", default: path.join(ROOT, "syntaxes", "cfml.tmLanguage") },
            tags: { type: "boolean", default: false },
        },
        strict: true,
    });

    if (values.only !== undefined && !(TARGETS as readonly string[]).includes(values.only)) {
        throw new Error(`--only must be one of: ${TARGETS.join(", ")} (got "${values.only}")`);
    }

    const targets: readonly Target[] = values.only ? [values.only as Target] : TARGETS;
    const docs = loadCfDocs(values.cfdocs);
    if (values.tags) {
        return { written: [], output: tagNamePattern(docs) };
    }

    const written: string[] = [];
    const lines = [`Read ${docs.functions.length} functions and ${docs.tags.length} tags from ${values.cfdocs}`];
    const show = (file: string) => path.relative(process.cwd(), file);

    if (targets.includes("snippets")) {
        const snippets = buildSnippets(docs);
        fs.mkdirSync(values.out, { recursive: true });
        for (const kind of ["functions", "tags"] as const) {
            const file = path.join(values.out, `${kind}.json`);
            fs.writeFileSync(file, JSON.stringify(snippets[kind], null, 4) + "\n", "utf8");
            written.push(file);
            lines.push(`Wrote ${show(file)} (${snippets[kind].length} snippets)`);
        }
    }

    if (targets.includes("grammar")) {
        const grammar = fs.readFileSync(values.grammar, "utf8");
        const before = grammarTags(grammar);
        const after = tagNamePattern(docs);
        if (before === after) {
            lines.push(`${show(values.grammar)} tag names are up to date`);
        } else {
            fs.writeFileSync(values.grammar, updateGrammarTags(grammar, after), "utf8");
            written.push(values.grammar);
            const { added, removed } = diffTagPatterns(before, after);
            const change =
                added.length + removed.length === 0
                    ? "same tags, new order"
                    : `${added.length} added${added.length ? ` (${added.join(", ")})` : ""}, ` +
                      `${removed.length} removed${removed.length ? ` (${removed.join(", ")})` : ""}`;
            lines.push(`Updated tag names in ${show(values.grammar)}: ${change}`);
        }
    }

    return { written, output: lines.join("\n") };
}

if (import.meta.main) {
    try {
        console.log(run(process.argv.slice(2)).output);
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
