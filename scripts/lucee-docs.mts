// Turns the Lucee docs JSON export (https://docs.lucee.org/lucee-docs-json.zip, extracted by
// download-lucee-docs.mts) into the snippet files the extension ships in resources/snippets/,
// and updates the tag-name list in syntaxes/cfml.tmLanguage.
// Pure functions only; the command-line tool is sync-lucee-docs.mts.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ISnippet } from "../src/data/CfmlSnippetsDataSource.ts";
import type { DocEntry, DocParam, DocsFile, TagSyntax } from "../src/docs/docsFile.ts";

/** A parameter of a tag or function, as described in the Lucee docs JSON. */
export interface LuceeDocParam {
    name: string;
    type: string;
    description?: string;
    required?: boolean;
    /** Tag attributes without a default have `false` (a boolean); real defaults are strings. */
    default?: string | number | boolean;
    /** Other accepted names, comma-separated. */
    aliases?: string;
    minimum_version?: string;
}

/** A Lucee docs entry. Only tags and functions are used; other types (listings) are ignored. */
export interface LuceeDoc {
    name: string;
    type: string;
    description: string;
    returns?: string;
    params?: LuceeDocParam[];
    /** Tags only: whether the tag takes a body and a closing tag. */
    body?: "required" | "optional" | "none";
    syntax?: string;
    member_details?: { name: string; type: string; returns?: string };
    engines?: { lucee?: { docs?: string; minimum_version?: string } };
}

export interface LuceeDocs {
    tags: LuceeDoc[];
    functions: LuceeDoc[];
}

export interface Snippets {
    tags: ISnippet[];
    functions: ISnippet[];
}

/**
 * Tags whose snippet also inserts the closing tag although Lucee's docs say the body is optional,
 * because in practice they almost always have one. Tags whose body is required always get one.
 */
export const CLOSED_TAGS = ["cfquery"];

/** Tags with no generated snippet: the extension has hand-written ones (TAG_SNIPPETS in src/data). */
export const EXCLUDED_TAGS = ["cfswitch", "cfloop", "cftry", "cfset"];

/** Names that functionName() would split in the wrong place, keyed by the lowercase name. */
export const FUNCTION_NAME_OVERRIDES: Record<string, string> = {
    acos: "acos",
    asin: "asin",
    bcrypthash: "bcryptHash",
    bcryptverify: "bcryptVerify",
    jsonata: "jsonata",
    lslcase: "lsLCase",
    lsucase: "lsUCase",
    scrypthash: "scryptHash",
    scryptverify: "scryptVerify",
};

/**
 * The function name in camelCase. The Lucee docs mix `listLast`, `QueryExecute` and `hTMLEditFormat`,
 * so a leading word or acronym is lowered, except for the capital that starts the next word:
 * `QueryExecute` → `queryExecute`, `ORMFlush` → `ormFlush`, `hTMLEditFormat` → `htmlEditFormat`,
 * `dE` → `de`, `EC2DescribeInstances` → `ec2DescribeInstances`.
 */
export function functionName(name: string): string {
    // Object.hasOwn, not `in`: CFML has a toString() function, and `"tostring" in {}` would look up the prototype.
    const key = name.toLowerCase();
    if (Object.hasOwn(FUNCTION_NAME_OVERRIDES, key)) {
        return FUNCTION_NAME_OVERRIDES[key];
    }

    // The first letter, whatever its case, and the capitals right after it.
    const head = /^[a-zA-Z][A-Z]*/.exec(name)?.[0] ?? "";
    const rest = name.slice(head.length);
    if (head.length <= 1 || !/^[a-z]/.test(rest)) {
        return head.toLowerCase() + rest;
    }

    return head.slice(0, -1).toLowerCase() + head.slice(-1) + rest;
}

/** Reads every tag and function from the `*.json` files in `dir`, in file-name order. */
export function loadLuceeDocs(dir: string): LuceeDocs {
    if (!fs.existsSync(dir)) {
        throw new Error(
            `Lucee docs not found at ${dir}. Run \`pnpm run download:lucee-docs\`, ` +
                "or pass --docs with the path to an extracted https://docs.lucee.org/lucee-docs-json.zip.",
        );
    }

    const result: LuceeDocs = { tags: [], functions: [] };
    const files = fs
        .readdirSync(dir)
        .filter((file) => path.extname(file) === ".json" && !file.startsWith("."))
        .sort();
    for (const file of files) {
        const doc: LuceeDoc = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
        if (doc.type === "tag") {
            result.tags.push(doc);
        } else if (doc.type === "function") {
            result.functions.push(doc);
        }
    }

    return result;
}

/** The parameter's default as text, or undefined when it has none. */
function defaultValue(param: LuceeDocParam): string | undefined {
    // Lucee marks "no default" on tag attributes with a boolean `false`; string "false" is a real default.
    if (param.default === undefined || param.default === null || param.default === false || param.default === "") {
        return undefined;
    }

    return String(param.default);
}

/** The "*name (type)* - description. **Default:** ... **Alias:** ..." line for one parameter. */
function paramHelp(param: LuceeDocParam): string {
    let help = `*${param.name} (${param.type})*`;
    const description = param.description?.trim();
    if (description) {
        help += ` - ${description}`;
    }

    // Don't produce "description.. **Default:**" when the description already ends a sentence.
    const separator = () => (/[.!?]$/.test(help) ? " " : ". ");
    const value = defaultValue(param);
    if (value !== undefined) {
        help += `${separator()}**Default:** *${value}*.`;
    }

    const aliases = param.aliases?.trim();
    if (aliases) {
        help += `${separator()}**Alias:** *${aliases.split(/\s*,\s*/).join(", ")}*.`;
    }

    return help + "\n";
}

/** The description, plus a link to the entry's page on docs.lucee.org when there is one. */
function describe(item: LuceeDoc): string {
    const text = item.description.trim();
    const url = item.engines?.lucee?.docs;
    if (!url) {
        return text;
    }

    const link = `[Lucee documentation](${url})`;
    return text ? `${text}\n\n${link}` : link;
}

/** `listLast(${1:list})`; optional parameters appear only in the documentation. */
export function createFunctionSnippet(item: LuceeDoc): ISnippet {
    const name = functionName(item.name);
    let code = `${name}(`;
    const returns = item.returns ? `${item.returns} ` : "";
    let doc = `${describe(item)}\n\n**USAGE:**\n*${returns}${name}(`;
    const docParams: string[] = [];
    let index = 1;

    const params = item.params ?? [];
    for (let i = 0; i < params.length; i++) {
        const param = params[i];
        if (param.required) {
            if (i > 0) {
                doc += ", ";
                code += ", ";
            }

            doc += param.name;
            code += `\${${index++}:${param.name}}`;
        } else {
            doc += " [";
            if (i > 0) {
                doc += ", ";
            }

            doc += `${param.name}]`;
        }

        docParams.push(paramHelp(param));
    }

    code += ")";
    doc += ")*\n\n**PARAMETERS:**\n\n" + docParams.join("\n");
    return { prefix: name, body: code, documentation: doc };
}

/** `<cfargument name="${1:name}">`; optional attributes appear only in the documentation. */
export function createTagSnippet(item: LuceeDoc): ISnippet {
    let code = `<${item.name}`;
    let doc = `${describe(item)}\n\n**USAGE:**\n*<${item.name}`;
    const docParams: string[] = [];
    let index = 1;

    for (const param of item.params ?? []) {
        if (param.required) {
            doc += ` ${param.name}=""`;
            code += ` ${param.name}="\${${index++}:${param.name}}"`;
        } else {
            doc += ` [${param.name}=""]`;
        }

        docParams.push(paramHelp(param));
    }

    if (item.body === "required" || CLOSED_TAGS.includes(item.name)) {
        code += `>\n</${item.name}>`;
        doc += `></${item.name}>*`;
    } else {
        code += ">";
        doc += ">*";
    }

    doc += "\n\n**PARAMETERS:**\n\n" + docParams.join("\n");
    return { prefix: item.name, body: code, documentation: doc };
}

export function buildSnippets(docs: LuceeDocs): Snippets {
    return {
        functions: docs.functions.map(createFunctionSnippet),
        tags: docs.tags.filter((tag) => !EXCLUDED_TAGS.includes(tag.name)).map(createTagSnippet),
    };
}

/**
 * Sentences of a description: split after . ! ? followed by whitespace (not after "e.g." or "i.e."), and at a ; with
 * no space after it, which some descriptions use to join two sentences ("…operator;Decrements…"), unlike "&amp; ".
 */
function sentences(text: string): string[] {
    return text
        .split(/(?<![.\s][a-z]\.[a-z]\.)(?<=[.!?])\s+|;(?=\S)/i)
        .map((sentence) => sentence.trim())
        .filter(Boolean);
}

const DEPRECATED_SENTENCE = [
    // "Deprecated: renamed to …", "**Deprecated** since Lucee 7.1.3 …", "Deprecated legacy function."
    /^\*{0,2}deprecated\b/i,
    // "this function is deprecated, use …", "This attribute has been deprecated and is non-functional."
    /\bthis (?:function|tag|attribute) (?:is|has been) deprecated\b/i,
    // "… operates identically to "S3AddACL", making it deprecated."
    /\bmaking it deprecated\b/i,
    // "This attribute has been obsoleted and removed from the language."
    /\bthis (?:function|tag|attribute) (?:is|has been) obsoleted\b/i,
];

/**
 * The Lucee docs export has no deprecation field; descriptions say it in a few fixed phrasings. Returns the
 * sentence that does (plus the next one when it only says "Deprecated." or the next gives the replacement), and
 * the version when it names one. Mentions of another, deprecated name ("Use this instead of the deprecated X") and
 * deprecated values in a list ("* CFMX_COMPAT: Deprecated.") don't count.
 */
export function deprecation(
    description: string | undefined,
): { deprecated: string; deprecatedSince?: string } | undefined {
    // A description that leads with a notice paragraph ("**Deprecated** since 7.1.3 … Set a timeout … instead.") keeps
    // all of it: the advice often comes a few sentences later.
    const [first, ...rest] = (description ?? "").trim().split(/\n\s*\n/);
    if (rest.length > 0 && DEPRECATED_SENTENCE[0].test(first)) {
        return withSince(first.trim());
    }

    const parts = sentences(description ?? "");
    const index = parts.findIndex((sentence) => DEPRECATED_SENTENCE.some((pattern) => pattern.test(sentence)));
    if (index < 0) {
        return undefined;
    }

    let deprecated = parts[index];
    const next = parts[index + 1];
    if (next && (/^\W*deprecated\W*$/i.test(deprecated) || /^use\b/i.test(next))) {
        deprecated = `${deprecated} ${next}`;
    }

    return withSince(deprecated);
}

function withSince(deprecated: string): { deprecated: string; deprecatedSince?: string } {
    const since = /deprecated\**\s+since\s+(?:Lucee\s+)?(\d+(?:\.\d+)+)/i.exec(deprecated)?.[1];
    return since ? { deprecated, deprecatedSince: since } : { deprecated };
}

function addDeprecation(target: DocEntry | DocParam, description: string | undefined): void {
    const found = deprecation(description);
    if (found) {
        Object.assign(target, found);
    }
}

function docParam(param: LuceeDocParam): DocParam {
    const result: DocParam = { name: param.name, type: param.type, required: param.required === true };
    const value = defaultValue(param);
    if (value !== undefined) {
        result.default = value;
    }

    const aliases = (param.aliases ?? "")
        .split(",")
        .map((alias) => alias.trim())
        .filter(Boolean);
    if (aliases.length > 0) {
        result.aliases = aliases;
    }

    const description = param.description?.trim();
    if (description) {
        result.description = description;
    }

    if (param.minimum_version) {
        result.since = param.minimum_version;
    }

    addDeprecation(result, description);
    return result;
}

function docEntry(item: LuceeDoc, isFunction: boolean): DocEntry | undefined {
    const url = item.engines?.lucee?.docs;
    if (!url) {
        return undefined;
    }

    const entry: DocEntry = {
        name: isFunction ? functionName(item.name) : item.name.toLowerCase(),
        syntax: item.syntax ?? "",
        description: item.description.trim(),
        params: (item.params ?? []).map(docParam),
        url,
    };
    if (isFunction && item.returns) {
        entry.returns = item.returns;
    }

    if (isFunction && item.member_details) {
        entry.member = { name: item.member_details.name, type: item.member_details.type };
    }

    const since = item.engines?.lucee?.minimum_version;
    if (since) {
        entry.since = since;
    }

    addDeprecation(entry, entry.description);

    if (!isFunction && item.body) {
        entry.body = item.body;
    }

    return entry;
}

/** The structured reference (resources/docs/lucee.json) behind hover and the docs command. */
export function buildDocsFile(docs: LuceeDocs, source?: string, tld?: ReadonlyMap<string, TagSyntax>): DocsFile {
    const entries = (items: LuceeDoc[], isFunction: boolean) =>
        items.map((item) => docEntry(item, isFunction)).filter((entry) => entry !== undefined);
    const tags = entries(docs.tags, false).map((tag) => {
        const tagSyntax = tld?.get(tag.name);
        return tagSyntax ? { ...tag, tagSyntax } : tag;
    });
    const file: DocsFile = { functions: entries(docs.functions, true), tags };
    return source ? { source, ...file } : file;
}

/** All tag names as a regex alternation (`cfabort|cfajaximport|...`), for the TextMate grammar. */
export function tagNamePattern(docs: LuceeDocs): string {
    return docs.tags.map((tag) => tag.name).join("|");
}

// The rule in syntaxes/cfml.tmLanguage that colors CFML tag names in script context:
//   <key>match</key> <string>(cfabort|cfajaximport|...)[$\w]*</string> <key>name</key> <string>entity.name.tag.cfml</string>
const GRAMMAR_TAG_RULE =
    /(<key>match<\/key>\s*<string>)\(([^()<]*)\)(\[\$\\w\]\*<\/string>\s*<key>name<\/key>\s*<string>entity\.name\.tag\.cfml<\/string>)/g;

/**
 * Replaces the tag-name alternation in the TextMate grammar (plist XML) with `pattern`.
 * Throws unless exactly one such rule exists, so a reshaped grammar fails loudly instead of being skipped.
 */
export function updateGrammarTags(grammar: string, pattern: string): string {
    if (!/^[\w]+(\|[\w]+)*$/.test(pattern)) {
        throw new Error(`Unexpected tag-name pattern (expected names separated by "|"): ${pattern.slice(0, 80)}`);
    }

    grammarTags(grammar); // validates that there is exactly one rule
    return grammar.replace(GRAMMAR_TAG_RULE, (_match, before: string, _old: string, after: string) => {
        return `${before}(${pattern})${after}`;
    });
}

/** Tag names present only in `before` or only in `after` (two `a|b|c` patterns). */
export function diffTagPatterns(before: string, after: string): { added: string[]; removed: string[] } {
    const oldTags = new Set(before.split("|"));
    const newTags = new Set(after.split("|"));
    return {
        added: [...newTags].filter((tag) => !oldTags.has(tag)),
        removed: [...oldTags].filter((tag) => !newTags.has(tag)),
    };
}

/** The current tag-name alternation in the grammar. */
export function grammarTags(grammar: string): string {
    const rules = [...grammar.matchAll(GRAMMAR_TAG_RULE)];
    if (rules.length !== 1) {
        throw new Error(
            `Expected exactly one "(tag|tag|...)[$\\w]*" rule with scope entity.name.tag.cfml in the grammar, found ${rules.length}.`,
        );
    }

    return rules[0][2];
}
