import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
    buildSnippets,
    type CfDoc,
    CLOSED_TAGS,
    createFunctionSnippet,
    createTagSnippet,
    diffTagPatterns,
    EXCLUDED_TAGS,
    grammarTags,
    loadCfDocs,
    tagNamePattern,
    updateGrammarTags,
} from "./cfdocs.mts";
import { DEFAULT_CFDOCS, run } from "./sync-cfdocs.mts";

const listLast: CfDoc = {
    name: "listLast",
    type: "function",
    returns: "string",
    description: "Gets the last element of a list.",
    params: [
        { name: "list", type: "string", required: true, description: "A list" },
        { name: "delimiters", type: "string", required: false, default: ",", description: "" },
        { name: "includeEmptyFields", type: "boolean", required: false, default: false, values: ["true", "false"] },
    ],
};

const cfargument: CfDoc = {
    name: "cfargument",
    type: "tag",
    description: "Defines an argument.",
    params: [
        { name: "name", type: "string", required: true },
        { name: "type", type: "string", required: false, values: ["any", "string"] },
        { name: "required", type: "boolean", required: true, values: ["true", "false"] },
    ],
};

describe("createFunctionSnippet", () => {
    test("required parameters become placeholders, optional ones are omitted from the body", () => {
        assert.equal(createFunctionSnippet(listLast).body, "listLast(${1:list})");
    });

    test("a required parameter with known values becomes a choice placeholder", () => {
        const doc: CfDoc = {
            name: "f",
            type: "function",
            returns: "void",
            description: "",
            params: [
                { name: "a", type: "string", required: true },
                { name: "mode", type: "string", required: true, values: ["x", "y"] },
            ],
        };
        assert.equal(createFunctionSnippet(doc).body, "f(${1:a}, ${2|x,y|})");
    });

    test("documentation shows usage, return type and every parameter", () => {
        assert.equal(
            createFunctionSnippet(listLast).documentation,
            "Gets the last element of a list.\n\n" +
                "**USAGE:**\n*string listLast(list [, delimiters] [, includeEmptyFields])*\n\n" +
                "**PARAMETERS:**\n\n" +
                "*list (string)* - A list\n\n" +
                "*delimiters (string)*. **Default:** *,*.\n\n" +
                "*includeEmptyFields (boolean)*. **Default:** *false*. **Values:** *true, false*.\n",
        );
    });

    test("a function without parameters", () => {
        const snippet = createFunctionSnippet({ name: "now", type: "function", returns: "date", description: "Now." });
        assert.deepEqual(snippet, {
            prefix: "now",
            body: "now()",
            documentation: "Now.\n\n**USAGE:**\n*date now()*\n\n**PARAMETERS:**\n\n",
        });
    });

    test("a missing return type is left out instead of printing 'undefined'", () => {
        const snippet = createFunctionSnippet({ name: "now", type: "function", description: "" });
        assert.match(snippet.documentation, /\*\*USAGE:\*\*\n\*now\(\)\*/);
    });

    test("a default after a description that ends a sentence doesn't double the period", () => {
        const doc: CfDoc = {
            name: "f",
            type: "function",
            returns: "void",
            description: "",
            params: [{ name: "flag", type: "boolean", required: false, default: true, description: "Enables it." }],
        };
        assert.match(
            createFunctionSnippet(doc).documentation,
            /\*flag \(boolean\)\* - Enables it\. \*\*Default:\*\* \*true\*\./,
        );
    });

    test("numeric zero defaults are documented; empty defaults are not", () => {
        const doc: CfDoc = {
            name: "f",
            type: "function",
            returns: "void",
            description: "",
            params: [
                { name: "start", type: "numeric", required: false, default: 0 },
                { name: "label", type: "string", required: false, default: "" },
            ],
        };
        const { documentation } = createFunctionSnippet(doc);
        assert.match(documentation, /\*start \(numeric\)\*\. \*\*Default:\*\* \*0\*\./);
        assert.doesNotMatch(documentation, /label \(string\)\*\. \*\*Default/);
    });
});

describe("createTagSnippet", () => {
    test("required attributes become placeholders separated by a single space", () => {
        assert.equal(createTagSnippet(cfargument).body, '<cfargument name="${1:name}" required="${2|true,false|}">');
    });

    test("documentation lists required and optional attributes", () => {
        assert.equal(
            createTagSnippet(cfargument).documentation,
            "Defines an argument.\n\n" +
                '**USAGE:**\n*<cfargument name="" [type=""] required="">*\n\n' +
                "**PARAMETERS:**\n\n" +
                "*name (string)*\n\n" +
                "*type (string)* **Values:** *any, string*.\n\n" +
                "*required (boolean)* **Values:** *true, false*.\n",
        );
    });

    test("container tags also insert the closing tag", () => {
        assert.ok(CLOSED_TAGS.includes("cfoutput"));
        const snippet = createTagSnippet({ name: "cfoutput", type: "tag", description: "" });
        assert.equal(snippet.body, "<cfoutput>\n</cfoutput>");
        assert.match(snippet.documentation, /\*<cfoutput><\/cfoutput>\*/);
    });

    test("every generated tag body starts with '<' (the completion provider relies on it)", () => {
        assert.ok(createTagSnippet(cfargument).body.startsWith("<"));
    });
});

describe("buildSnippets", () => {
    test("builds one snippet per function and tag, skipping tags with hand-written snippets", () => {
        const excluded = EXCLUDED_TAGS.map((name): CfDoc => ({ name, type: "tag", description: "" }));
        const snippets = buildSnippets({ functions: [listLast], tags: [cfargument, ...excluded] });
        assert.deepEqual(
            snippets.functions.map((s) => s.prefix),
            ["listLast"],
        );
        assert.deepEqual(
            snippets.tags.map((s) => s.prefix),
            ["cfargument"],
        );
    });
});

describe("tagNamePattern", () => {
    test("joins tag names into a regex alternation, including excluded tags", () => {
        const pattern = tagNamePattern({
            functions: [listLast],
            tags: [cfargument, { name: "cfset", type: "tag", description: "" }],
        });
        assert.equal(pattern, "cfargument|cfset");
    });
});

/** A minimal plist grammar with the tag-name rule, as in syntaxes/cfml.tmLanguage. */
function grammarWith(pattern: string, extraRules = ""): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>patterns</key>
	<array>
		<dict>
			<key>match</key>
			<string>\\b[A-Z][_$\\dA-Z]*\\b</string>
			<key>name</key>
			<string>variable.other.constant.cfml</string>
		</dict>
		<dict>
			<key>match</key>
			<string>(${pattern})[$\\w]*</string>
			<key>name</key>
			<string>entity.name.tag.cfml</string>
		</dict>${extraRules}
	</array>
</dict>
</plist>
`;
}

describe("grammar tag names", () => {
    test("grammarTags reads the current tag-name alternation", () => {
        assert.equal(grammarTags(grammarWith("cfabort|cfif")), "cfabort|cfif");
    });

    test("updateGrammarTags replaces only the tag-name alternation", () => {
        const before = grammarWith("cfabort|cfif");
        const after = updateGrammarTags(before, "cfabort|cfif|cfstopwatch");
        assert.equal(after, grammarWith("cfabort|cfif|cfstopwatch"));
    });

    test("other entity.name.tag.cfml rules are left alone", () => {
        const other = `
\t\t<dict>
\t\t\t<key>match</key>
\t\t\t<string>&lt;/?cf[a-z]+</string>
\t\t\t<key>name</key>
\t\t\t<string>entity.name.tag.cfml</string>
\t\t</dict>`;
        const after = updateGrammarTags(grammarWith("cfabort", other), "cfabort|cfif");
        assert.equal(after, grammarWith("cfabort|cfif", other));
    });

    test("fails loudly when the rule is missing or ambiguous", () => {
        assert.throws(() => updateGrammarTags("<plist></plist>", "cfabort"), /found 0/);
        const twice = grammarWith("cfabort", grammarWith("cfif").split("<array>")[1].split("</array>")[0]);
        assert.throws(() => updateGrammarTags(twice, "cfabort"), /found 2/);
    });

    test("rejects a pattern that isn't plain tag names", () => {
        assert.throws(
            () => updateGrammarTags(grammarWith("cfabort"), "cfabort|<script>"),
            /Unexpected tag-name pattern/,
        );
        assert.throws(() => updateGrammarTags(grammarWith("cfabort"), "cfabort|(cfif)"), /Unexpected tag-name pattern/);
        assert.throws(() => updateGrammarTags(grammarWith("cfabort"), ""), /Unexpected tag-name pattern/);
    });

    test("diffTagPatterns lists added and removed tags", () => {
        assert.deepEqual(diffTagPatterns("cfabort|cfif|cfold", "cfabort|cfif|cfnew"), {
            added: ["cfnew"],
            removed: ["cfold"],
        });
    });

    test("the repository grammar has exactly one tag-name rule that the sync can update", () => {
        const grammar = fs.readFileSync(path.join(import.meta.dirname, "..", "syntaxes", "cfml.tmLanguage"), "utf8");
        const tags = grammarTags(grammar).split("|");
        assert.ok(tags.includes("cfabort") && tags.includes("cfoutput"), "tag list looks like CFML tags");
        assert.equal(updateGrammarTags(grammar, tags.join("|")), grammar, "round-trips unchanged");
    });
});

describe("loadCfDocs and the CLI", () => {
    let tmp: string;
    let repo: string;
    let out: string;
    let grammarFile: string;

    function writeDoc(file: string, content: unknown) {
        fs.writeFileSync(path.join(repo, "data", "en", file), JSON.stringify(content));
    }

    /** Runs the CLI against the fake checkout. Always passes --out and --grammar so the real files are never touched. */
    function cli(...args: string[]) {
        return run(["--cfdocs", repo, "--out", out, "--grammar", grammarFile, ...args]);
    }

    const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(out, file), "utf8"));

    beforeEach(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cfdocs-test-"));
        repo = path.join(tmp, "cfdocs");
        out = path.join(tmp, "out");
        grammarFile = path.join(tmp, "cfml.tmLanguage");
        fs.mkdirSync(path.join(repo, "data", "en"), { recursive: true });
        writeDoc("listlast.json", listLast);
        writeDoc("cfargument.json", cfargument);
        writeDoc("cfstopwatch.json", { name: "cfstopwatch", type: "tag", description: "" });
        writeDoc("abs.json", { name: "abs", type: "function", returns: "numeric", description: "" });
        writeDoc("guide.json", { name: "guide", type: "listing", description: "" });
        fs.writeFileSync(path.join(repo, "data", "en", "README.txt"), "not json");
        fs.writeFileSync(grammarFile, grammarWith("cfargument|cfold"));
    });

    afterEach(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test("reads tags and functions in file-name order and ignores other entries and files", () => {
        const docs = loadCfDocs(repo);
        assert.deepEqual(
            docs.functions.map((d) => d.name),
            ["abs", "listLast"],
        );
        assert.deepEqual(
            docs.tags.map((d) => d.name),
            ["cfargument", "cfstopwatch"],
        );
    });

    test("fails with a helpful message when the checkout is missing", () => {
        assert.throws(
            () => loadCfDocs(path.join(repo, "missing")),
            /cfdocs data not found .*git submodule update --init vendor\/cfdocs/,
        );
    });

    test("reads the vendor/cfdocs submodule by default", () => {
        assert.equal(DEFAULT_CFDOCS, path.join(import.meta.dirname, "..", "vendor", "cfdocs"));
    });

    test("by default syncs both the snippets and the grammar", () => {
        const result = cli();
        assert.deepEqual(
            result.written.map((f) => path.basename(f)),
            ["functions.json", "tags.json", "cfml.tmLanguage"],
        );
        assert.deepEqual(
            readJson("functions.json").map((s: { prefix: string }) => s.prefix),
            ["abs", "listLast"],
        );
        assert.deepEqual(readJson("tags.json")[0], createTagSnippet(cfargument));
        assert.equal(fs.readFileSync(grammarFile, "utf8"), grammarWith("cfargument|cfstopwatch"));
        assert.match(result.output, /Read 2 functions and 2 tags/);
        assert.match(result.output, /1 added \(cfstopwatch\), 1 removed \(cfold\)/);
    });

    test("--only snippets leaves the grammar alone", () => {
        const result = cli("--only", "snippets");
        assert.deepEqual(
            result.written.map((f) => path.basename(f)),
            ["functions.json", "tags.json"],
        );
        assert.equal(fs.readFileSync(grammarFile, "utf8"), grammarWith("cfargument|cfold"));
    });

    test("--only grammar leaves the snippets alone", () => {
        const result = cli("--only", "grammar");
        assert.deepEqual(result.written, [grammarFile]);
        assert.equal(fs.existsSync(out), false);
        assert.equal(fs.readFileSync(grammarFile, "utf8"), grammarWith("cfargument|cfstopwatch"));
    });

    test("an up-to-date grammar is not rewritten", () => {
        fs.writeFileSync(grammarFile, grammarWith("cfargument|cfstopwatch"));
        const result = cli("--only", "grammar");
        assert.deepEqual(result.written, []);
        assert.match(result.output, /tag names are up to date/);
    });

    test("a reordered tag list is reported as such", () => {
        fs.writeFileSync(grammarFile, grammarWith("cfstopwatch|cfargument"));
        const result = cli("--only", "grammar");
        assert.match(result.output, /same tags, new order/);
        assert.equal(fs.readFileSync(grammarFile, "utf8"), grammarWith("cfargument|cfstopwatch"));
    });

    test("rejects an unknown --only target", () => {
        assert.throws(() => cli("--only", "themes"), /--only must be one of: snippets, grammar/);
    });

    test("writes stable, diff-friendly JSON", () => {
        cli("--only", "snippets");
        const text = fs.readFileSync(path.join(out, "tags.json"), "utf8");
        assert.ok(text.startsWith('[\n    {\n        "prefix": "cfargument",'));
        assert.ok(text.endsWith("]\n"));
    });

    test("--tags prints the tag-name pattern and writes nothing", () => {
        const result = cli("--tags");
        assert.equal(result.output, "cfargument|cfstopwatch");
        assert.deepEqual(result.written, []);
        assert.equal(fs.existsSync(out), false);
        assert.equal(fs.readFileSync(grammarFile, "utf8"), grammarWith("cfargument|cfold"));
    });

    test("ignores a '--' separator anywhere (pnpm passes it through from `pnpm run snippets -- ...`)", () => {
        assert.equal(cli("--", "--tags").output, "cfargument|cfstopwatch");
        assert.equal(run(["--tags", "--", "--cfdocs", repo]).output, "cfargument|cfstopwatch");
    });

    test("rejects unknown options", () => {
        assert.throws(() => run(["--cfdoc", repo]), /Unknown option '--cfdoc'/);
    });
});
