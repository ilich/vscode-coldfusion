import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { DEFAULT_DOCS_DIR, SOURCE_FILE } from "./download-lucee-docs.mts";
import {
    buildDocsFile,
    buildSnippets,
    CLOSED_TAGS,
    createFunctionSnippet,
    createTagSnippet,
    deprecation,
    diffTagPatterns,
    EXCLUDED_TAGS,
    functionName,
    grammarTags,
    type LuceeDoc,
    loadLuceeDocs,
    tagNamePattern,
    updateGrammarTags,
} from "./lucee-docs.mts";
import { tldTagSyntax } from "./lucee-tld.mts";
import { run } from "./sync-lucee-docs.mts";

// Shaped like the entries in https://docs.lucee.org/lucee-docs-json.zip.
const listLast: LuceeDoc = {
    name: "listLast",
    type: "function",
    returns: "string",
    description: "Gets the last element of a list.",
    params: [
        { name: "list", type: "string", required: true, description: "A list" },
        { name: "delimiters", type: "string", required: false, default: ",", aliases: "delimiter", description: "" },
        { name: "includeEmptyFields", type: "boolean", required: false, default: "false" },
    ],
};

// Lucee writes `default: false` (a boolean) for every tag attribute that has no default.
const cfargument: LuceeDoc = {
    name: "cfargument",
    type: "tag",
    body: "none",
    description: "Defines an argument.",
    params: [
        { name: "name", type: "string", required: true, default: false },
        { name: "type", type: "string", required: false, default: false, description: "The type.\n" },
        { name: "required", type: "boolean", required: true, default: false },
    ],
};

describe("functionName", () => {
    test("lowers a leading capital or acronym to camelCase and leaves camelCase names alone", () => {
        const cases: Record<string, string> = {
            listLast: "listLast",
            abs: "abs",
            cfusion_decrypt: "cfusion_decrypt",
            QueryExecute: "queryExecute",
            SerializeJSON: "serializeJSON",
            IsIPv6: "isIPv6",
            ORMFlush: "ormFlush",
            CSRFGenerateToken: "csrfGenerateToken",
            HMAC: "hmac",
            EC2DescribeInstances: "ec2DescribeInstances",
            S3AddACL: "s3AddACL",
            // The export lowers only the first letter of some acronyms.
            hTMLEditFormat: "htmlEditFormat",
            lSParseNumber: "lsParseNumber",
            rEFind: "reFind",
            dE: "de",
            isIPv6: "isIPv6",
            bitSHLN: "bitSHLN",
            // Overrides, matched whatever the case.
            JSONata: "jsonata",
            LSLCase: "lsLCase",
            aCos: "acos",
            BCryptHash: "bcryptHash",
            // Names of Object.prototype members must not pick up inherited properties of the override map.
            toString: "toString",
            ValueOf: "valueOf",
        };
        for (const [name, expected] of Object.entries(cases)) {
            assert.equal(functionName(name), expected, name);
        }
    });

    test("is applied to the prefix, body and usage line", () => {
        const snippet = createFunctionSnippet({ name: "QueryExecute", type: "function", description: "" });
        assert.equal(snippet.prefix, "queryExecute");
        assert.equal(snippet.body, "queryExecute()");
        assert.match(snippet.documentation, /\*queryExecute\(\)\*/);
    });
});

describe("createFunctionSnippet", () => {
    test("required parameters become placeholders, optional ones are omitted from the body", () => {
        assert.equal(createFunctionSnippet(listLast).body, "listLast(${1:list})");
    });

    test("documentation shows usage, return type and every parameter", () => {
        assert.equal(
            createFunctionSnippet(listLast).documentation,
            "Gets the last element of a list.\n\n" +
                "**USAGE:**\n*string listLast(list [, delimiters] [, includeEmptyFields])*\n\n" +
                "**PARAMETERS:**\n\n" +
                "*list (string)* - A list\n\n" +
                "*delimiters (string)*. **Default:** *,*. **Alias:** *delimiter*.\n\n" +
                "*includeEmptyFields (boolean)*. **Default:** *false*.\n",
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

    test("links to the entry's page on docs.lucee.org", () => {
        const url = "https://docs.lucee.org/reference/functions/now.html";
        const snippet = createFunctionSnippet({
            name: "now",
            type: "function",
            description: "Now.\n",
            engines: { lucee: { docs: url } },
        });
        assert.ok(snippet.documentation.startsWith(`Now.\n\n[Lucee documentation](${url})\n\n**USAGE:**`));
    });

    test("a default after a description that ends a sentence doesn't double the period", () => {
        const doc: LuceeDoc = {
            name: "f",
            type: "function",
            returns: "void",
            description: "",
            params: [
                {
                    name: "flag",
                    type: "boolean",
                    required: false,
                    default: "true",
                    aliases: "on, enabled",
                    description: "Enables it.",
                },
            ],
        };
        assert.match(
            createFunctionSnippet(doc).documentation,
            /\*flag \(boolean\)\* - Enables it\. \*\*Default:\*\* \*true\*\. \*\*Alias:\*\* \*on, enabled\*\./,
        );
    });

    test("zero and string 'false' defaults are documented; empty and boolean false defaults are not", () => {
        const doc: LuceeDoc = {
            name: "f",
            type: "function",
            returns: "void",
            description: "",
            params: [
                { name: "start", type: "numeric", required: false, default: 0 },
                { name: "strict", type: "boolean", required: false, default: "false" },
                { name: "label", type: "string", required: false, default: "" },
                { name: "other", type: "string", required: false, default: false },
            ],
        };
        const { documentation } = createFunctionSnippet(doc);
        assert.match(documentation, /\*start \(numeric\)\*\. \*\*Default:\*\* \*0\*\./);
        assert.match(documentation, /\*strict \(boolean\)\*\. \*\*Default:\*\* \*false\*\./);
        assert.doesNotMatch(documentation, /label \(string\)\*\. \*\*Default/);
        assert.doesNotMatch(documentation, /other \(string\)\*\. \*\*Default/);
    });
});

describe("createTagSnippet", () => {
    test("required attributes become placeholders separated by a single space", () => {
        assert.equal(createTagSnippet(cfargument).body, '<cfargument name="${1:name}" required="${2:required}">');
    });

    test("documentation lists required and optional attributes, without Lucee's `false` 'no default'", () => {
        assert.equal(
            createTagSnippet(cfargument).documentation,
            "Defines an argument.\n\n" +
                '**USAGE:**\n*<cfargument name="" [type=""] required="">*\n\n' +
                "**PARAMETERS:**\n\n" +
                "*name (string)*\n\n" +
                "*type (string)* - The type.\n\n" +
                "*required (boolean)*\n",
        );
    });

    test("tags whose body is required also insert the closing tag", () => {
        const snippet = createTagSnippet({ name: "cflock", type: "tag", body: "required", description: "" });
        assert.equal(snippet.body, "<cflock>\n</cflock>");
        assert.match(snippet.documentation, /\*<cflock><\/cflock>\*/);
    });

    test("tags with an optional body insert the closing tag only when listed in CLOSED_TAGS", () => {
        assert.ok(CLOSED_TAGS.includes("cfquery"));
        assert.equal(
            createTagSnippet({ name: "cfquery", type: "tag", body: "optional", description: "" }).body,
            "<cfquery>\n</cfquery>",
        );
        assert.equal(
            createTagSnippet({ name: "cfdump", type: "tag", body: "optional", description: "" }).body,
            "<cfdump>",
        );
    });

    test("every generated tag body starts with '<' (the completion provider relies on it)", () => {
        assert.ok(createTagSnippet(cfargument).body.startsWith("<"));
    });
});

describe("buildSnippets", () => {
    test("builds one snippet per function and tag, skipping tags with hand-written snippets", () => {
        const excluded = EXCLUDED_TAGS.map((name): LuceeDoc => ({ name, type: "tag", description: "" }));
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

describe("buildDocsFile", () => {
    const arrayAppend: LuceeDoc = {
        name: "ArrayAppend",
        type: "function",
        syntax: "arrayAppend(array, value)",
        description: "Appends a value.",
        returns: "boolean",
        member_details: { name: "append", type: "array", returns: "array" },
        engines: {
            lucee: {
                docs: "https://docs.lucee.org/reference/functions/arrayappend.html",
                minimum_version: "6.0.0.105",
            },
        },
        params: [{ name: "array", type: "array", required: true }],
    };
    const linked = { lucee: { docs: "https://docs.lucee.org/x.html" } };

    test("keeps syntax, description, returns, member function, version and link", () => {
        const entry = buildDocsFile({ tags: [], functions: [arrayAppend] }).functions[0];
        assert.equal(entry.name, "arrayAppend");
        assert.equal(entry.syntax, "arrayAppend(array, value)");
        assert.equal(entry.description, "Appends a value.");
        assert.deepEqual(entry.member, { name: "append", type: "array" });
        assert.equal(entry.since, "6.0.0.105");
        assert.equal(entry.url, "https://docs.lucee.org/reference/functions/arrayappend.html");
        assert.equal(entry.returns, "boolean");
    });

    test("omits empty versions, missing returns and member details", () => {
        const doc: LuceeDoc = {
            name: "abs",
            type: "function",
            description: "",
            engines: { lucee: { docs: "https://docs.lucee.org/abs.html", minimum_version: "" } },
        };
        const entry = buildDocsFile({ tags: [], functions: [doc] }).functions[0];
        assert.ok(!("since" in entry));
        assert.ok(!("returns" in entry));
        assert.ok(!("member" in entry));
        assert.deepEqual(entry.params, []);
    });

    test("parameters: aliases split, defaults as text, per-parameter version", () => {
        const doc: LuceeDoc = {
            name: "f",
            type: "function",
            description: "",
            engines: linked,
            params: [
                { name: "a", type: "string", aliases: "a, b," },
                { name: "b", type: "string", default: false },
                { name: "c", type: "numeric", default: 0 },
                { name: "d", type: "boolean", default: "false", minimum_version: "7.0.0.1", required: true },
            ],
        };
        const [a, b, c, d] = buildDocsFile({ tags: [], functions: [doc] }).functions[0].params;
        assert.deepEqual(a.aliases, ["a", "b"]);
        assert.equal(a.required, false);
        assert.ok(!("default" in b));
        assert.ok(!("aliases" in b));
        assert.equal(c.default, "0");
        assert.equal(d.default, "false");
        assert.equal(d.since, "7.0.0.1");
        assert.equal(d.required, true);
    });

    test("tags are lower-case with the cf prefix and keep body", () => {
        const doc: LuceeDoc = { name: "cfQuery", type: "tag", body: "required", description: "", engines: linked };
        const entry = buildDocsFile({ tags: [doc], functions: [] }).tags[0];
        assert.equal(entry.name, "cfquery");
        assert.equal(entry.body, "required");
    });

    test("skips entries without a docs link and records the source", () => {
        const docs = { tags: [], functions: [arrayAppend, { name: "nolink", type: "function", description: "" }] };
        const file = buildDocsFile(docs, "x.zip, SHA-1 1234");
        assert.deepEqual(
            file.functions.map((f) => f.name),
            ["arrayAppend"],
        );
        assert.equal(file.source, "x.zip, SHA-1 1234");
        assert.ok(!("source" in buildDocsFile(docs)));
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

describe("loadLuceeDocs and the CLI", () => {
    let tmp: string;
    let docsDir: string;
    let out: string;
    let grammarFile: string;
    let docsOut: string;

    function writeDoc(file: string, content: unknown) {
        fs.writeFileSync(path.join(docsDir, file), JSON.stringify(content));
    }

    /** Runs the CLI against the fake docs. Always passes --out, --grammar and --docs-out so the real files are never touched. */
    function cli(...args: string[]) {
        return run(["--docs", docsDir, "--out", out, "--grammar", grammarFile, "--docs-out", docsOut, ...args]);
    }

    const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(out, file), "utf8"));

    beforeEach(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lucee-docs-test-"));
        docsDir = path.join(tmp, "lucee-docs");
        out = path.join(tmp, "out");
        grammarFile = path.join(tmp, "cfml.tmLanguage");
        docsOut = path.join(tmp, "docs", "lucee.json");
        fs.mkdirSync(docsDir, { recursive: true });
        writeDoc("listlast.json", listLast);
        writeDoc("cfargument.json", cfargument);
        writeDoc("cfstopwatch.json", { name: "cfstopwatch", type: "tag", description: "" });
        writeDoc("abs.json", { name: "abs", type: "function", returns: "numeric", description: "" });
        writeDoc("functions.json", { name: "All CFML Functions", type: "listing", description: "" });
        fs.writeFileSync(path.join(docsDir, "README.txt"), "not json");
        fs.writeFileSync(grammarFile, grammarWith("cfargument|cfold"));
    });

    afterEach(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test("reads tags and functions in file-name order and ignores other entries and files", () => {
        const docs = loadLuceeDocs(docsDir);
        assert.deepEqual(
            docs.functions.map((d) => d.name),
            ["abs", "listLast"],
        );
        assert.deepEqual(
            docs.tags.map((d) => d.name),
            ["cfargument", "cfstopwatch"],
        );
    });

    test("fails with a helpful message when the docs are missing", () => {
        assert.throws(
            () => loadLuceeDocs(path.join(docsDir, "missing")),
            /Lucee docs not found .*pnpm run download:lucee-docs/,
        );
    });

    test("reads vendor/lucee-docs by default", () => {
        assert.equal(DEFAULT_DOCS_DIR, path.join(import.meta.dirname, "..", "vendor", "lucee-docs"));
    });

    test("names the downloaded archive when the download recorded it", () => {
        const source = {
            url: "https://docs.lucee.org/lucee-docs-json.zip",
            sha1: "fab5c15ab1c3",
            lastModified: "Tue, 08 Dec 2026",
        };
        fs.writeFileSync(path.join(docsDir, SOURCE_FILE), JSON.stringify(source));
        assert.match(
            cli("--only", "grammar").output,
            /Read 2 functions and 2 tags from .*lucee-docs \(lucee-docs-json\.zip of Tue, 08 Dec 2026, SHA-1 fab5c15a\)/,
        );
    });

    test("by default syncs the snippets, the docs file and the grammar", () => {
        // The fake export has no core-base.tld (sync-lucee-docs.test.mts tests that case).
        const result = cli("--no-tld");
        assert.deepEqual(
            result.written.map((f) => path.basename(f)),
            ["functions.json", "tags.json", "cfml.tmLanguage", "lucee.json"],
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
        assert.equal(run(["--tags", "--", "--docs", docsDir]).output, "cfargument|cfstopwatch");
    });

    test("rejects unknown options", () => {
        assert.throws(() => run(["--doc", docsDir]), /Unknown option '--doc'/);
    });
});

describe("deprecation", () => {
    test("this function is deprecated, with the advice that follows", () => {
        assert.deepEqual(deprecation("this function is deprecated, use instead ListCompact"), {
            deprecated: "this function is deprecated, use instead ListCompact",
        });
    });

    test("a sentence that starts with Deprecated", () => {
        assert.deepEqual(deprecation("Deprecated: renamed to Argon2Verify() for consistency. Verifies a hash."), {
            deprecated: "Deprecated: renamed to Argon2Verify() for consistency.",
        });
    });

    test("a tag or attribute that has been deprecated", () => {
        assert.equal(
            deprecation("This tag has been deprecated and is non-functional.")?.deprecated,
            "This tag has been deprecated and is non-functional.",
        );
        assert.equal(
            deprecation('This attribute has been deprecated, use instead the attribute "multipart".')?.deprecated,
            'This attribute has been deprecated, use instead the attribute "multipart".',
        );
    });

    test("a notice paragraph is kept whole, with its version", () => {
        const notice =
            "**Deprecated** since Lucee 7.1.3 ([LDEV-6919](https://x)). It still works, but it can't stop a query. " +
            "Set a timeout on the operation itself instead.";
        assert.deepEqual(deprecation(`${notice}\n\nSets the amount of time Lucee waits.\n`), {
            deprecated: notice,
            deprecatedSince: "7.1.3",
        });
    });

    test("a lone Deprecated. takes the sentence after it", () => {
        assert.equal(
            deprecation("Deprecated. This attribute is now ignored and the collection's language is used.")?.deprecated,
            "Deprecated. This attribute is now ignored and the collection's language is used.",
        );
    });

    test("an attribute that has been obsoleted", () => {
        assert.equal(
            deprecation("This attribute has been obsoleted and removed from the language. It is non-functional.")
                ?.deprecated,
            "This attribute has been obsoleted and removed from the language.",
        );
    });

    test("an entity's semicolon and an abbreviation don't end the sentence", () => {
        assert.equal(
            deprecation("this function is deprecated, use A &amp; B instead.")?.deprecated,
            "this function is deprecated, use A &amp; B instead.",
        );
        assert.equal(
            deprecation("this function is deprecated, use a newer one, e.g. X. Other text.")?.deprecated,
            "this function is deprecated, use a newer one, e.g. X.",
        );
    });

    test("making it deprecated, mid-description", () => {
        assert.equal(
            deprecation('Adds an ACL. This function operates identically to "S3AddACL", making it deprecated. More.')
                ?.deprecated,
            'This function operates identically to "S3AddACL", making it deprecated.',
        );
    });

    test("stops at a semicolon that starts the next sentence", () => {
        assert.equal(
            deprecation("this function is deprecated, use instead the -- operator;Decrements the current number")
                ?.deprecated,
            "this function is deprecated, use instead the -- operator",
        );
    });

    test("a replacement that mentions the deprecated name is not deprecated", () => {
        assert.equal(
            deprecation("Generates a hash. Use this instead of the deprecated GenerateArgon2Hash()."),
            undefined,
        );
    });

    test("deprecated values of an attribute don't deprecate the attribute", () => {
        for (const text of [
            "The algorithm. * MD5: default. * CFMX_COMPAT: Deprecated. Lucee uses the MD5 algorithm instead.",
            'values are: - true (default): compression enabled - none (deprecated): use "false" instead',
            "**perl**: Perl5 engine. Default up to Lucee 8, **deprecated**: Lucee 9 uses `java` as default.",
            "- warn,warning: Use of deprecated APIs, poor use of API",
            undefined,
        ]) {
            assert.equal(deprecation(text), undefined, text);
        }
    });

    test("buildDocsFile records deprecations on entries and parameters", () => {
        const file = buildDocsFile({
            functions: [
                {
                    name: "ListTrim",
                    type: "function",
                    description: "this function is deprecated, use instead ListCompact",
                    engines: { lucee: { docs: "https://docs.lucee.org/x.html" } },
                    params: [],
                },
            ],
            tags: [
                {
                    name: "cfquery",
                    type: "tag",
                    description: "Runs SQL.",
                    engines: { lucee: { docs: "https://docs.lucee.org/q.html" } },
                    params: [
                        {
                            name: "dbName",
                            type: "string",
                            required: false,
                            description: "This attribute has been deprecated and is non-functional.",
                        },
                        {
                            name: "requestTimeout",
                            type: "numeric",
                            required: false,
                            description: "**Deprecated** since Lucee 7.1.3. It still works.\n\nSets the timeout.",
                        },
                    ],
                },
            ],
        });
        assert.equal(file.functions[0].deprecated, "this function is deprecated, use instead ListCompact");
        assert.equal(file.tags[0].params[0].deprecated, "This attribute has been deprecated and is non-functional.");
        assert.equal(file.tags[0].params[1].deprecatedSince, "7.1.3");
        assert.ok(!("deprecated" in file.tags[0]));
    });
});

// A fragment shaped like Lucee's core-base.tld.
const TLD = `<?xml version="1.0" encoding="ISO-8859-1"?>
<taglib>
	<name-space>cf</name-space>
	<!-- Set -->
	<tag>
		<name>set</name>
		<body-content>empty</body-content>
		<attribute-type>noName</attribute-type>
		<attribute><type>any</type><name>noName</name></attribute>
	</tag>
	<tag>
		<name>Include</name>
		<body-content>empty</body-content>
		<script><type>single</type><rtexprvalue>true</rtexprvalue></script>
		<attribute-type>fixed</attribute-type>
		<attribute><type>object</type><name>cachedWithin</name></attribute>
		<attribute><type>string</type><name>template</name><script-support>required</script-support></attribute>
	</tag>
	<tag>
		<name>Lock</name>
		<body-content>must</body-content>
		<script><type>multiple</type></script>
		<attribute-type>fixed</attribute-type>
		<attribute><type>string</type><name>name</name></attribute>
	</tag>
	<tag>
		<name>Script</name>
		<tdbt-class>lucee.transformer.cfml.script.CFMLScriptTransformer</tdbt-class>
		<body-content>must</body-content>
		<attribute-type>fixed</attribute-type>
	</tag>
</taglib>`;

describe("tldTagSyntax", () => {
    test("reads body content, script form and expression attributes per tag", () => {
        assert.deepEqual(Object.fromEntries(tldTagSyntax(TLD)), {
            cfset: { bodyContent: "empty", expressionAttribute: true },
            cfinclude: { bodyContent: "empty", script: "single", scriptAttribute: "template" },
            cflock: { bodyContent: "must", script: "multiple" },
            cfscript: { bodyContent: "must", scriptBody: true },
        });
    });

    test("maps tagDependent, the bodycontent spelling and a missing body", () => {
        const map = tldTagSyntax(
            "<tag><name>a</name><body-content>tagDependent</body-content></tag>" +
                "<tag><name>b</name><bodycontent>free</bodycontent></tag><tag><name>c</name></tag><tag></tag>",
        );
        assert.deepEqual(
            [...map],
            [
                ["cfa", { bodyContent: "tagdependent" }],
                ["cfb", { bodyContent: "free" }],
                ["cfc", { bodyContent: "free" }],
            ],
        );
    });
});

describe("buildDocsFile with a tag library", () => {
    test("adds tagSyntax to the tags the TLD defines and to no others", () => {
        const linked = { lucee: { docs: "https://docs.lucee.org/x" } };
        const tag = (name: string): LuceeDoc => ({ name, type: "tag", description: "", engines: linked });
        const file = buildDocsFile(
            { tags: [tag("cfLock"), tag("cfMail")], functions: [] },
            undefined,
            tldTagSyntax(TLD),
        );
        assert.deepEqual(file.tags[0].tagSyntax, { bodyContent: "must", script: "multiple" });
        assert.ok(!("tagSyntax" in file.tags[1]));
    });
});
