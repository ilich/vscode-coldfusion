// Syncs the extension with the Lucee docs, by default those that download-lucee-docs.mts extracted
// into vendor/lucee-docs/:
//   - resources/snippets/functions.json and tags.json (function and tag snippets)
//   - the tag-name list in syntaxes/cfml.tmLanguage (tag-name highlighting)
//   - resources/docs/lucee.json (the structured reference for hover and the docs command)
//
// Usage: node scripts/sync-lucee-docs.mts [--docs <dir>] [--only snippets|grammar|docs]
//                                         [--out <dir>] [--grammar <file>] [--docs-out <file>] [--tags]
//                                         [--no-tld]
// See CONTRIBUTING.md ("Syncing with the Lucee docs").
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_DOCS_DIR, describeSource, readDocsSource, TLD_FILE } from "./download-lucee-docs.mts";
import {
    buildDocsFile,
    buildSnippets,
    diffTagPatterns,
    grammarTags,
    loadLuceeDocs,
    tagNamePattern,
    updateGrammarTags,
} from "./lucee-docs.mts";
import { tldTagSyntax } from "./lucee-tld.mts";

const ROOT = path.join(import.meta.dirname, "..");
const TARGETS = ["snippets", "grammar", "docs"] as const;
type Target = (typeof TARGETS)[number];

export interface RunResult {
    /** Files written. Snippet files are always rewritten; the grammar only when its tag list changed. */
    written: string[];
    /** Text for stdout. */
    output: string;
}

export function run(argv: string[]): RunResult {
    const { values } = parseArgs({
        // `pnpm run snippets -- --docs x` passes the `--` through (after any options already in
        // the script). This tool takes no positional arguments, so drop it.
        args: argv.filter((arg) => arg !== "--"),
        options: {
            docs: { type: "string", default: DEFAULT_DOCS_DIR },
            only: { type: "string" },
            out: { type: "string", default: path.join(ROOT, "resources", "snippets") },
            grammar: { type: "string", default: path.join(ROOT, "syntaxes", "cfml.tmLanguage") },
            "docs-out": { type: "string", default: path.join(ROOT, "resources", "docs", "lucee.json") },
            tags: { type: "boolean", default: false },
            "no-tld": { type: "boolean", default: false },
        },
        strict: true,
    });

    if (values.only !== undefined && !(TARGETS as readonly string[]).includes(values.only)) {
        throw new Error(`--only must be one of: ${TARGETS.join(", ")} (got "${values.only}")`);
    }

    const targets: readonly Target[] = values.only ? [values.only as Target] : TARGETS;
    const docs = loadLuceeDocs(values.docs);
    if (values.tags) {
        return { written: [], output: tagNamePattern(docs) };
    }

    const written: string[] = [];
    const show = (file: string) => path.relative(process.cwd(), file) || ".";
    const tldFile = path.join(values.docs, TLD_FILE);
    // Without the TLD the docs file has no tag syntax facts, and the parser then flags valid code
    // (`<cfif x GT 1>`): write one only when asked to, and check before writing anything.
    if (targets.includes("docs") && !values["no-tld"] && !fs.existsSync(tldFile)) {
        throw new Error(
            `${show(tldFile)} is missing, so the docs file would have no tag syntax for the parser. ` +
                "Run pnpm run download:lucee-docs (with --zip, pass --tld too), " +
                "or pass --no-tld to write the docs file without it.",
        );
    }
    const source = readDocsSource(values.docs);
    const lines = [
        `Read ${docs.functions.length} functions and ${docs.tags.length} tags from ${show(values.docs)}` +
            (source ? ` (${describeSource(source)})` : ""),
    ];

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

    if (targets.includes("docs")) {
        const file = values["docs-out"];
        const tld = values["no-tld"] ? undefined : tldTagSyntax(fs.readFileSync(tldFile, "latin1"));
        const docsFile = buildDocsFile(docs, source && describeSource(source), tld);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(docsFile, null, 4) + "\n", "utf8");
        written.push(file);
        lines.push(
            `Wrote ${show(file)} (${docsFile.functions.length} functions, ${docsFile.tags.length} tags` +
                (tld ? `, ${docsFile.tags.filter((tag) => tag.tagSyntax).length} with syntax from ${TLD_FILE}` : "") +
                ")",
        );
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
