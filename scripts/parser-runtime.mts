// Loads the compiled CFML parser (out/parser, built by `tsc -p ./`) for the benchmark and corpus
// scripts, with the tag table of the real Lucee docs, as the extension uses it.
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import type * as ParserModule from "../src/parser/index.ts";
import type { DocsFile } from "../src/docs/docsFile.ts";

export type Parser = typeof ParserModule;
export type { ParseResult, SourceKind, TagSyntaxTable, TextChange } from "../src/parser/index.ts";

export const ROOT = path.join(import.meta.dirname, "..");

const require = createRequire(import.meta.url);

/** The compiled parser. Exits with a message when `out/parser` hasn't been built. */
export function loadParser(): Parser {
    const file = path.join(ROOT, "out", "parser", "index.js");
    if (!fs.existsSync(file)) {
        console.error(`${file} is missing: run \`tsc -p ./\` first.`);
        process.exit(2);
    }
    return require(file) as Parser;
}

/** The tag table of resources/docs/lucee.json. */
export function luceeTags(parser: Parser): ParserModule.TagSyntaxTable {
    const docs = JSON.parse(fs.readFileSync(path.join(ROOT, "resources", "docs", "lucee.json"), "utf8")) as DocsFile;
    return parser.tagTableFromDocs(docs);
}

/**
 * The invariants the parser tests check on every input (`checkInvariants` in
 * src/parser/test/helpers.ts): no crash, tokens cover the text, every node inside its parent.
 * Throws an `AssertionError` when one fails.
 */
export function loadInvariantCheck(): (result: ParserModule.ParseResult) => void {
    const helpers = require(path.join(ROOT, "out", "parser", "test", "helpers.js")) as {
        checkInvariants: (result: ParserModule.ParseResult) => void;
    };
    return helpers.checkInvariants;
}
