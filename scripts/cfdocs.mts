// Turns cfdocs (https://github.com/foundeo/cfdocs) data into the snippet files the extension ships
// in resources/snippets/, and updates the tag-name list in syntaxes/cfml.tmLanguage.
// Pure functions only; the command-line tool is sync-cfdocs.mts.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ISnippet } from "../src/data/CfmlSnippetsDataSource.ts";

/** A parameter of a tag or function, as described in cfdocs `data/en/*.json`. */
export interface CfDocParam {
    name: string;
    type: string;
    description?: string;
    required?: boolean;
    default?: string | number | boolean;
    values?: string[];
}

/** A cfdocs entry. Only tags and functions are used; other types (guides, etc.) are ignored. */
export interface CfDoc {
    name: string;
    type: string;
    description: string;
    returns?: string;
    params?: CfDocParam[];
}

export interface CfDocs {
    tags: CfDoc[];
    functions: CfDoc[];
}

export interface Snippets {
    tags: ISnippet[];
    functions: ISnippet[];
}

/** Tags whose snippet also inserts the closing tag. */
export const CLOSED_TAGS = [
    "cfoutput",
    "cfquery",
    "cfif",
    "cfscript",
    "cffunction",
    "cfcomponent",
    "cfmail",
    "cfsavecontent",
];

/** Tags with no generated snippet: the extension has hand-written ones (TAG_SNIPPETS in src/data). */
export const EXCLUDED_TAGS = ["cfswitch", "cfloop", "cftry", "cfset"];

/** Reads every tag and function from `<repo>/data/en/*.json`, in file-name order. */
export function loadCfDocs(repo: string): CfDocs {
    const docsDir = path.join(repo, "data", "en");
    if (!fs.existsSync(docsDir)) {
        throw new Error(
            `cfdocs data not found at ${docsDir}. Run \`git submodule update --init vendor/cfdocs\`, ` +
                "or pass --cfdocs with the path to a checkout of https://github.com/foundeo/cfdocs.",
        );
    }

    const result: CfDocs = { tags: [], functions: [] };
    const files = fs
        .readdirSync(docsDir)
        .filter((file) => path.extname(file) === ".json")
        .sort();
    for (const file of files) {
        const doc: CfDoc = JSON.parse(fs.readFileSync(path.join(docsDir, file), "utf8"));
        if (doc.type === "tag") {
            result.tags.push(doc);
        } else if (doc.type === "function") {
            result.functions.push(doc);
        }
    }

    return result;
}

/** The "*name (type)* - description. **Default:** ... **Values:** ..." line for one parameter. */
function paramHelp(param: CfDocParam): string {
    let help = `*${param.name} (${param.type})*`;
    if (param.description && param.description.length > 0) {
        help += ` - ${param.description}`;
    }

    // `false` and `0` are real defaults; only a missing or empty value means "no default".
    if (param.default !== undefined && param.default !== null && param.default !== "") {
        // Don't produce "description.. **Default:**" when the description already ends a sentence.
        const separator = /[.!?]$/.test(help.trimEnd()) ? " " : ". ";
        help += `${separator}**Default:** *${param.default}*.`;
    }

    if (param.values && param.values.length > 0) {
        help += " **Values:** *" + param.values.join(", ") + "*.";
    }

    return help + "\n";
}

/** A snippet placeholder: a choice list when the parameter has known values, otherwise its name. */
function placeholder(index: number, param: CfDocParam): string {
    return param.values && param.values.length > 0
        ? `\${${index}|${param.values.join(",")}|}`
        : `\${${index}:${param.name}}`;
}

/** `abs(${1:number})`; optional parameters appear only in the documentation. */
export function createFunctionSnippet(item: CfDoc): ISnippet {
    let code = `${item.name}(`;
    const returns = item.returns ? `${item.returns} ` : "";
    let doc = `${item.description}\n\n**USAGE:**\n*${returns}${item.name}(`;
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
            code += placeholder(index++, param);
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
    return { prefix: item.name, body: code, documentation: doc };
}

/** `<cfargument name="${1:name}">`; optional attributes appear only in the documentation. */
export function createTagSnippet(item: CfDoc): ISnippet {
    let code = `<${item.name}`;
    let doc = `${item.description}\n\n**USAGE:**\n*<${item.name}`;
    const docParams: string[] = [];
    let index = 1;

    for (const param of item.params ?? []) {
        if (param.required) {
            doc += ` ${param.name}=""`;
            code += ` ${param.name}="${placeholder(index++, param)}"`;
        } else {
            doc += ` [${param.name}=""]`;
        }

        docParams.push(paramHelp(param));
    }

    if (CLOSED_TAGS.includes(item.name)) {
        code += `>\n</${item.name}>`;
        doc += `></${item.name}>*`;
    } else {
        code += ">";
        doc += ">*";
    }

    doc += "\n\n**PARAMETERS:**\n\n" + docParams.join("\n");
    return { prefix: item.name, body: code, documentation: doc };
}

export function buildSnippets(docs: CfDocs): Snippets {
    return {
        functions: docs.functions.map(createFunctionSnippet),
        tags: docs.tags.filter((tag) => !EXCLUDED_TAGS.includes(tag.name)).map(createTagSnippet),
    };
}

/** All tag names as a regex alternation (`cfabort|cfadmin|...`), for the TextMate grammar. */
export function tagNamePattern(docs: CfDocs): string {
    return docs.tags.map((tag) => tag.name).join("|");
}

// The rule in syntaxes/cfml.tmLanguage that colors CFML tag names in script context:
//   <key>match</key> <string>(cfabort|cfadmin|...)[$\w]*</string> <key>name</key> <string>entity.name.tag.cfml</string>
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
