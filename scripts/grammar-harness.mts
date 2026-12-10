// Tokenizes CFML with syntaxes/cfml.tmLanguage, using the same TextMate engine as VS Code
// (vscode-textmate + vscode-oniguruma). Grammars the CFML grammar includes, such as source.js
// and source.sql, come from the built-in extensions of the VS Code that @vscode/test-electron
// downloads into .vscode-test/ (the same copy `pnpm run test:vscode` uses).
import * as fs from "node:fs";
import * as path from "node:path";
import { downloadAndUnzipVSCode } from "@vscode/test-electron";
import oniguruma from "vscode-oniguruma";
import textmate from "vscode-textmate";
import type { IGrammar, Registry } from "vscode-textmate";

export interface Token {
    text: string;
    scopes: string[];
}

const ROOT = path.join(import.meta.dirname, "..");
const CFML_SCOPE = "text.html.cfm";
/** The grammar of `.cfs` script-only templates. It includes the CFML grammar's CFScript rules. */
const CFSCRIPT_SCOPE = "source.cfscript";
/** The DocBox injection grammar, which VS Code injects into the CFML grammar (`injectTo` in package.json). */
const DOCBOX_SCOPE = "comment.documentation.docbox.cfml.injection";
const REQUIRED_SCOPES = ["source.js", "source.sql"];

interface GrammarContribution {
    scopeName?: string;
    path?: string;
}

/** Maps each grammar scope name to its file, for every grammar VS Code ships. */
function builtInGrammars(extensionsDir: string): Map<string, string> {
    const grammars = new Map<string, string>();
    for (const name of fs.readdirSync(extensionsDir)) {
        const manifest = path.join(extensionsDir, name, "package.json");
        if (!fs.existsSync(manifest)) {
            continue;
        }
        const contributes = JSON.parse(fs.readFileSync(manifest, "utf8")).contributes ?? {};
        for (const grammar of (contributes.grammars ?? []) as GrammarContribution[]) {
            if (grammar.scopeName && grammar.path && !grammars.has(grammar.scopeName)) {
                grammars.set(grammar.scopeName, path.join(extensionsDir, name, grammar.path));
            }
        }
    }
    return grammars;
}

async function loadRegistry(): Promise<Registry> {
    const executable = await downloadAndUnzipVSCode({ cachePath: path.join(ROOT, ".vscode-test") });
    const appDir =
        process.platform === "darwin"
            ? path.join(path.dirname(executable), "..", "Resources", "app")
            : path.join(path.dirname(executable), "resources", "app");
    const extensionsDir = path.join(appDir, "extensions");
    const grammars = builtInGrammars(extensionsDir);
    for (const scope of REQUIRED_SCOPES) {
        if (!grammars.has(scope)) {
            throw new Error(`VS Code built-in grammar ${scope} not found under ${extensionsDir}`);
        }
    }
    grammars.set(CFML_SCOPE, path.join(ROOT, "syntaxes", "cfml.tmLanguage"));
    grammars.set(CFSCRIPT_SCOPE, path.join(ROOT, "syntaxes", "cfscript.tmLanguage.json"));
    grammars.set(DOCBOX_SCOPE, path.join(ROOT, "syntaxes", "docbox.tmLanguage.json"));

    const wasm = fs.readFileSync(path.join(ROOT, "node_modules", "vscode-oniguruma", "release", "onig.wasm"));
    await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
    const registry = new textmate.Registry({
        onigLib: Promise.resolve({
            createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
            createOnigString: (text) => new oniguruma.OnigString(text),
        }),
        loadGrammar: async (scopeName) => {
            const file = grammars.get(scopeName);
            return file ? textmate.parseRawGrammar(fs.readFileSync(file, "utf8"), file) : null;
        },
        // As injectTo in package.json does in VS Code.
        getInjections: (scopeName) =>
            scopeName === CFML_SCOPE || scopeName === CFSCRIPT_SCOPE ? [DOCBOX_SCOPE] : undefined,
    });
    return registry;
}

let registry: Promise<Registry> | undefined;
const loaded = new Map<string, Promise<IGrammar>>();

function grammarFor(scopeName: string): Promise<IGrammar> {
    let grammar = loaded.get(scopeName);
    if (!grammar) {
        registry ??= loadRegistry();
        grammar = registry.then(async (r) => {
            const g = await r.loadGrammar(scopeName);
            if (!g) {
                throw new Error(`Could not load ${scopeName}`);
            }
            return g;
        });
        loaded.set(scopeName, grammar);
    }
    return grammar;
}

/** Tokenizes `source` line by line as a `.cfm`/`.cfc` file. Whitespace-only tokens are dropped and `text` is trimmed. */
export function tokenize(source: string): Promise<Token[][]> {
    return tokenizeWith(CFML_SCOPE, source);
}

/** Tokenizes `source` as a `.cfs` script-only template, like tokenize. */
export function tokenizeCfs(source: string): Promise<Token[][]> {
    return tokenizeWith(CFSCRIPT_SCOPE, source);
}

async function tokenizeWith(scopeName: string, source: string): Promise<Token[][]> {
    const grammar = await grammarFor(scopeName);
    let state = textmate.INITIAL;
    return source.split("\n").map((line) => {
        const result = grammar.tokenizeLine(line, state);
        state = result.ruleStack;
        return result.tokens
            .map((t) => ({ text: line.slice(t.startIndex, t.endIndex).trim(), scopes: t.scopes }))
            .filter((t) => t.text !== "");
    });
}

/** The `nth` (0-based) token on `line` whose text is exactly `text`. */
export function token(lines: Token[][], line: number, text: string, nth = 0): Token {
    const found = (lines[line] ?? []).filter((t) => t.text === text)[nth];
    if (!found) {
        const listing = (lines[line] ?? []).map((t) => `  ${JSON.stringify(t.text)} → ${t.scopes.at(-1)}`).join("\n");
        throw new Error(`No token ${JSON.stringify(text)} (#${nth}) on line ${line}. Tokens:\n${listing}`);
    }
    return found;
}

/** True when one of the token's scopes is `scope` or starts with `scope.`. */
export function hasScope(t: Token, scope: string): boolean {
    return t.scopes.some((s) => s === scope || s.startsWith(scope + "."));
}
