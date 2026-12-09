// Finds the CFML declaration (function, component, interface or property) that a DocBox comment or
// hint belongs to. A lightweight text scanner, not a parser: it reads just enough of one declaration.
// Works on plain text and offsets, so it doesn't depend on a vscode.TextDocument.

export type DeclarationKind = "function" | "component" | "interface" | "property";

export interface DocArgument {
    name: string;
    type?: string;
    required: boolean;
    hasHint: boolean;
    /** Tag syntax only: offset where ` hint=""` goes (after the last attribute); undefined when it has a hint. */
    hintOffset?: number;
}

export interface Declaration {
    syntax: "script" | "tag";
    kind: DeclarationKind;
    name?: string;
    /** Script functions: the word before `function`, if it isn't a modifier. Tags: `returntype`. */
    returnType?: string;
    arguments: DocArgument[];
    /** Offset of the declaration's first character: the first modifier/keyword in script, `<` in tags. */
    start: number;
    /** Has a `hint` attribute (script or tag). */
    hasHint: boolean;
    /** Tag syntax only: where ` hint=""` goes on the declaration's own tag; undefined when it has a hint. */
    hintOffset?: number;
    /** Script only: the `/** … *\/` comment directly above (only whitespace between). */
    docComment?: { start: number; end: number; text: string };
}

// ---------------------------------------------------------------------------------------------
// Script
// ---------------------------------------------------------------------------------------------

/**
 * A copy of CFScript `text` with comments blanked and string contents blanked (quotes kept), so
 * pattern searches and bracket matching can't be fooled by them. Offsets and line breaks are kept.
 */
export function maskScript(text: string): string {
    return scanScript(text).masked;
}

interface ScriptScan {
    masked: string;
    /** [start, end) of every comment. */
    comments: [number, number][];
}

function scanScript(text: string): ScriptScan {
    const comments: [number, number][] = [];
    const out = text.split("");
    const blank = (from: number, to: number) => {
        for (let k = from; k < to; k++) {
            if (out[k] !== "\n" && out[k] !== "\r") {
                out[k] = " ";
            }
        }
    };

    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === "/" && text[i + 1] === "/") {
            const end = text.indexOf("\n", i);
            const stop = end === -1 ? text.length : end;
            blank(i, stop);
            i = stop;
        } else if (ch === "/" && text[i + 1] === "*") {
            const end = text.indexOf("*/", i + 2);
            const stop = end === -1 ? text.length : end + 2;
            comments.push([i, stop]);
            blank(i, stop);
            i = stop;
        } else if (ch === '"' || ch === "'") {
            // CFML escapes a quote by doubling it.
            let j = i + 1;
            while (j < text.length) {
                if (text[j] === ch) {
                    if (text[j + 1] === ch) {
                        j += 2;
                        continue;
                    }
                    break;
                }
                j++;
            }
            blank(i + 1, Math.min(j, text.length));
            i = j + 1;
        } else {
            i++;
        }
    }

    return { masked: out.join(""), comments };
}

const CFSCRIPT = /<cfscript\b[^>]*>([\s\S]*?)(?:<\/cfscript\s*>|$)/gi;

/** A script file (script component): its first code, after comments, isn't markup. */
function isScriptFile(text: string): boolean {
    return !text.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, "").startsWith("<");
}

/** [start, end] of the body of every `<cfscript>` block in `markup`. */
function cfscriptBodies(markup: string): [number, number][] {
    return [...markup.matchAll(CFSCRIPT)].map((m) => {
        const start = m.index + m[0].indexOf(">") + 1;
        return [start, start + m[1].length];
    });
}

/**
 * Like scanScript, but in a tag-based file only the `<cfscript>` bodies are kept: HTML and tag
 * markup are blanked first, so an apostrophe in page text can't open a "string".
 */
function scanCode(text: string): ScriptScan {
    if (isScriptFile(text)) {
        return scanScript(text);
    }

    const markup = maskTagComments(text);
    const kept = markup.replace(/[^\r\n]/g, " ").split("");
    for (const [start, end] of cfscriptBodies(markup)) {
        for (let k = start; k < end; k++) {
            kept[k] = text[k];
        }
    }

    return scanScript(kept.join(""));
}

const OPEN = "([{";
const CLOSE = ")]}";

/** Index of the bracket closing the one at `open` in masked text, or -1. */
function matchingBracket(masked: string, open: number): number {
    let depth = 0;
    for (let i = open; i < masked.length; i++) {
        if (OPEN.includes(masked[i])) {
            depth++;
        } else if (CLOSE.includes(masked[i])) {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }

    return -1;
}

/** Splits masked text at top-level commas; returns [start, end) ranges. */
function splitTopLevel(masked: string, from: number, to: number): [number, number][] {
    const parts: [number, number][] = [];
    let depth = 0;
    let partStart = from;
    for (let i = from; i < to; i++) {
        const ch = masked[i];
        if (OPEN.includes(ch)) {
            depth++;
        } else if (CLOSE.includes(ch)) {
            depth--;
        } else if (ch === "," && depth === 0) {
            parts.push([partStart, i]);
            partStart = i + 1;
        }
    }

    parts.push([partStart, to]);
    return parts.filter(([s, e]) => masked.slice(s, e).trim() !== "");
}

function parseScriptArgument(masked: string, start: number, end: number): DocArgument {
    const part = masked.slice(start, end);
    const equals = part.indexOf("=");
    const words = (equals === -1 ? part : part.slice(0, equals)).trim().split(/\s+/);
    const required = words[0].toLowerCase() === "required";
    const rest = required ? words.slice(1) : words;
    // [type] name, then optional metadata attributes (`restargsource="path"`): the name is never past the second word.
    const nameIndex = Math.min(rest.length - 1, 1);
    return {
        name: rest[nameIndex],
        type: nameIndex === 1 ? rest[0] : undefined,
        required,
        hasHint: false,
    };
}

const MODIFIERS = "public|private|package|remote|static|final|abstract";
const FUNCTION_SOURCE = `(?<![\\w$.])((?:(?:${MODIFIERS})\\s+)*)(?:([\\w$.\\[\\]]+)\\s+)?function\\s+([\\w$]+)\\s*\\(`;
const COMPONENT_SOURCE = "(?<![\\w$.])(?:(?:abstract|final)\\s+)*(component|interface)\\b(?=\\s|\\{)(?!\\s*[=;.(\\[])";
const PROPERTY_SOURCE = "(?<![\\w$.])property\\b(?=\\s)(?!\\s*[=;.(\\[])";

interface ScriptFunction {
    decl: Declaration;
    /** Offset of the closing `}` of the body, or of the `;` for a function without a body. */
    end: number;
}

/** Reads the script function whose regex match is `m` (from FUNCTION_SOURCE) in masked text. */
function readScriptFunction(masked: string, m: RegExpExecArray): ScriptFunction | undefined {
    const [whole, , type, name] = m;
    const parenOpen = m.index + whole.length - 1;
    const parenClose = matchingBracket(masked, parenOpen);
    if (parenClose === -1) {
        return undefined;
    }

    const args = splitTopLevel(masked, parenOpen + 1, parenClose).map(([s, e]) => parseScriptArgument(masked, s, e));
    // Attributes sit between `)` and the body `{` (or `;` for an abstract or interface function).
    const bodyMatch = /[{;]/.exec(masked.slice(parenClose + 1));
    const bodyStart = bodyMatch ? parenClose + 1 + bodyMatch.index : masked.length;
    const attributes = masked.slice(parenClose + 1, bodyStart);
    const end = bodyMatch && bodyMatch[0] === "{" ? matchingBracket(masked, bodyStart) : bodyStart;
    const isModifier = type !== undefined && new RegExp(`^(${MODIFIERS})$`, "i").test(type);
    return {
        decl: {
            syntax: "script",
            kind: "function",
            name,
            returnType: type === undefined || isModifier ? undefined : type,
            arguments: args,
            start: m.index,
            hasHint: /(?<![\w$.])hint\s*=/i.test(attributes),
        },
        end: end === -1 ? masked.length : end,
    };
}

/** Reads a component, interface or property starting at `start` in masked text. */
function readScriptOther(masked: string, start: number, kind: DeclarationKind): Declaration {
    const stop = /[{;\n]/.exec(masked.slice(start));
    const header = masked.slice(start, stop ? start + stop.index : masked.length);
    return {
        syntax: "script",
        kind,
        arguments: [],
        start,
        hasHint: /(?<![\w$.])hint\s*=/i.test(header),
    };
}

/** The `/** … *\/` comment that ends right before `start`, with only whitespace between. */
function docCommentBefore(text: string, comments: [number, number][], start: number): Declaration["docComment"] {
    let i = start;
    while (i > 0 && /\s/.test(text[i - 1])) {
        i--;
    }

    const comment = comments.find(([, end]) => end === i);
    if (!comment || !text.startsWith("/**", comment[0]) || text.startsWith("/**/", comment[0])) {
        return undefined;
    }

    return { start: comment[0], end: i, text: text.slice(comment[0], i) };
}

function withDocComment(text: string, comments: [number, number][], decl: Declaration): Declaration {
    const docComment = docCommentBefore(text, comments, decl.start);
    return docComment ? { ...decl, docComment } : decl;
}

/** Every script declaration in masked text, in order. */
function scriptDeclarations(masked: string): ScriptFunction[] {
    const found: ScriptFunction[] = [];
    for (const m of masked.matchAll(new RegExp(FUNCTION_SOURCE, "gi"))) {
        const fn = readScriptFunction(masked, m);
        if (fn) {
            found.push(fn);
        }
    }

    for (const m of masked.matchAll(new RegExp(COMPONENT_SOURCE, "gi"))) {
        const kind = m[1].toLowerCase() as DeclarationKind;
        found.push({ decl: readScriptOther(masked, m.index, kind), end: m.index });
    }

    for (const m of masked.matchAll(new RegExp(PROPERTY_SOURCE, "gi"))) {
        found.push({ decl: readScriptOther(masked, m.index, "property"), end: m.index });
    }

    return found.sort((a, b) => a.decl.start - b.decl.start);
}

/** The script declaration that is the next code after `offset`, skipping only whitespace and comments. */
export function declarationAfter(text: string, offset: number): Declaration | undefined {
    const { masked, comments } = scanCode(text);
    let p = offset;
    while (p < masked.length && /\s/.test(masked[p])) {
        p++;
    }

    const found = scriptDeclarations(masked).find((d) => d.decl.start === p);
    return found ? withDocComment(text, comments, found.decl) : undefined;
}

function lineStart(text: string, offset: number): number {
    return text.lastIndexOf("\n", offset - 1) + 1;
}

function scriptDeclarationAt(text: string, offset: number): Declaration | undefined {
    const { masked, comments } = scanCode(text);
    const all = scriptDeclarations(masked);
    const containing = all
        .filter((d) => d.decl.kind === "function" && d.decl.start <= offset && offset <= d.end + 1)
        .at(-1);
    const chosen = containing ?? all.find((d) => d.decl.start >= lineStart(text, offset));
    return chosen ? withDocComment(text, comments, chosen.decl) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------------------------

/** Blanks CFML comments (`<!--- … --->`), keeping offsets and line breaks. */
function maskTagComments(text: string): string {
    return text.replace(/<!---[\s\S]*?--->/g, (comment) => comment.replace(/[^\r\n]/g, " "));
}

const TAG_SOURCE =
    "<(cffunction|cfcomponent|cfinterface|cfproperty|cfargument)\\b((?:\\s+[\\w:.-]+(?:\\s*=\\s*(?:\"(?:[^\"#]|#(?:[^#\"]|\"[^\"]*\")*#|#)*\"|'(?:[^'#]|#(?:[^#']|'[^']*')*#|#)*'|[^\\s\"'>]+))?)*)\\s*/?>";
const ATTRIBUTE =
    /([\w:.-]+)(?:\s*=\s*("(?:[^"#]|#(?:[^#"]|"[^"]*")*#|#)*"|'(?:[^'#]|#(?:[^#']|'[^']*')*#|#)*'|[^\s"'>]+))?/g;

interface TagMatch {
    tag: string;
    start: number;
    end: number;
    attributes: Map<string, string>;
    /** End of the last attribute: where ` hint=""` goes. */
    attributesEnd: number;
}

function readTag(m: RegExpExecArray): TagMatch {
    const attributes = new Map<string, string>();
    for (const a of m[2].matchAll(ATTRIBUTE)) {
        attributes.set(a[1].toLowerCase(), (a[2] ?? "").replace(/^["']|["']$/g, ""));
    }

    return {
        tag: m[1].toLowerCase(),
        start: m.index,
        end: m.index + m[0].length,
        attributes,
        attributesEnd: m.index + 1 + m[1].length + m[2].length,
    };
}

const TAG_KINDS: Record<string, DeclarationKind> = {
    cffunction: "function",
    cfcomponent: "component",
    cfinterface: "interface",
    cfproperty: "property",
};

function tagDeclaration(tag: TagMatch, args: TagMatch[]): Declaration {
    const hasHint = tag.attributes.has("hint");
    return {
        syntax: "tag",
        kind: TAG_KINDS[tag.tag],
        name: tag.attributes.get("name"),
        returnType: tag.attributes.get("returntype"),
        arguments: args.map((a) => {
            const argHasHint = a.attributes.has("hint");
            return {
                name: a.attributes.get("name") ?? "",
                type: a.attributes.get("type"),
                required: /^(true|yes)$/i.test(a.attributes.get("required") ?? ""),
                hasHint: argHasHint,
                hintOffset: argHasHint ? undefined : a.attributesEnd,
            };
        }),
        start: tag.start,
        hasHint,
        hintOffset: hasHint ? undefined : tag.attributesEnd,
    };
}

function tagDeclarationAt(text: string, offset: number): Declaration | undefined {
    const masked = maskTagComments(text);
    const tags = [...masked.matchAll(new RegExp(TAG_SOURCE, "gi"))].map(readTag);
    const closes = [...masked.matchAll(/<\/cffunction\s*>/gi)].map((m) => m.index + m[0].length);

    // Each <cffunction> runs to its </cffunction>, or to the next <cffunction> if it isn't closed.
    const functions = tags
        .filter((t) => t.tag === "cffunction")
        .map((fn, i, all) => {
            const nextOpen = all[i + 1]?.start ?? masked.length;
            const close = closes.find((c) => c > fn.end);
            const end = close !== undefined && close <= nextOpen ? close : nextOpen;
            const args = tags.filter((t) => t.tag === "cfargument" && t.start > fn.start && t.start < end);
            return { fn, end, args };
        });

    const containing = functions.find((f) => f.fn.start <= offset && offset <= f.end);
    if (containing) {
        return tagDeclaration(containing.fn, containing.args);
    }

    const from = lineStart(text, offset);
    const next = tags.find((t) => t.tag in TAG_KINDS && t.start >= from);
    if (!next) {
        return undefined;
    }

    const args = next.tag === "cffunction" ? (functions.find((f) => f.fn === next)?.args ?? []) : [];
    return tagDeclaration(next, args);
}

/**
 * The declaration "Add DocBox Documentation" works on: the function containing `offset`, including its
 * body (and, in tags, its <cfargument> tags); otherwise the first declaration starting on offset's line or below.
 */
export function declarationAt(text: string, offset: number, isScript: boolean): Declaration | undefined {
    return isScript ? scriptDeclarationAt(text, offset) : tagDeclarationAt(text, offset);
}

/**
 * True when `offset` is in CFScript that DocBox documents: anywhere in a script file (a script
 * component), or inside a `<cfscript>` block of a tag-based file. HTML `<script>` blocks are not.
 */
export function isDocBoxScript(text: string, offset: number): boolean {
    if (isScriptFile(text)) {
        return true;
    }

    return cfscriptBodies(maskTagComments(text)).some(([start, end]) => start <= offset && offset <= end);
}
