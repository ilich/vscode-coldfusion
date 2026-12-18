export type DocSymbol =
    | { kind: "function"; name: string; start: number; end: number }
    | { kind: "member"; name: string; start: number; end: number }
    /** name lower-case with the cf prefix: "cfquery", also for script tags ("query" → "cfquery"). */
    | { kind: "tag"; name: string; start: number; end: number }
    | { kind: "attribute"; tag: string; name: string; start: number; end: number };

/** Words that never resolve as script tags. */
export const SCRIPT_KEYWORDS: readonly string[] = [
    "if",
    "else",
    "for",
    "while",
    "do",
    "switch",
    "case",
    "default",
    "break",
    "continue",
    "return",
    "try",
    "catch",
    "finally",
    "rethrow",
    "abort",
    "exit",
    "var",
];

const KEYWORDS = new Set(SCRIPT_KEYWORDS);

/** CF tags whose body is an expression rather than `name=value` attributes. */
const EXPRESSION_TAGS = new Set(["cfset", "cfif", "cfelseif", "cfreturn"]);

/** Tags whose text evaluates `#…#`. */
const OUTPUT_TAGS = new Set(["cfoutput", "cfquery"]);

const isWord = (ch: string | undefined): boolean => ch !== undefined && /[\w$]/.test(ch);
const isSpace = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);
const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= "0" && ch <= "9";

/**
 * A single forward pass over the text up to the word at the offset. Each scan method consumes one
 * construct and stops as soon as the word is reached (`done`). A loop that finds itself past the word's
 * start has skipped it as text (markup, a string or a comment), so the word resolves to nothing.
 */
class Scanner {
    private readonly text: string;
    private readonly start: number;
    private readonly end: number;
    private readonly name: string;
    private i = 0;
    /** Depth of `<cfoutput>`/`<cfquery>`, where markup evaluates `#…#`. */
    private outputDepth = 0;
    done = false;
    result: DocSymbol | undefined;

    constructor(text: string, start: number, end: number) {
        this.text = text;
        this.start = start;
        this.end = end;
        this.name = text.slice(start, end);
    }

    scanMarkup(): void {
        const text = this.text;
        while (!this.done && this.i < text.length) {
            if (this.i > this.start) {
                return this.finish(undefined);
            }

            if (text.startsWith("<!---", this.i)) {
                this.skipCfmlComment();
            } else if (text[this.i] === "<" && this.isCfTag()) {
                this.scanTag();
            } else if (text[this.i] === "#" && this.outputDepth > 0) {
                if (text[this.i + 1] === "#") {
                    this.i += 2;
                } else if (!this.markupExpressionCloses(this.i + 1)) {
                    // An unpaired `#` (CSS `color:#fff`, or one being typed) is text, not the start of code.
                    this.i++;
                } else {
                    this.i++;
                    this.scanExpression("#");
                }
            } else {
                this.i++;
            }
        }
    }

    scanScript(block: boolean): void {
        const text = this.text;
        let statement = true;
        let prevDot = false;
        let scriptTag: string | undefined;
        while (!this.done && this.i < text.length) {
            if (this.i > this.start) {
                return this.finish(undefined);
            }

            const ch = text[this.i];
            if (block && text.slice(this.i, this.i + 10).toLowerCase() === "</cfscript") {
                return;
            } else if (text.startsWith("//", this.i)) {
                const eol = text.indexOf("\n", this.i);
                this.i = eol < 0 ? text.length : eol;
            } else if (text.startsWith("/*", this.i)) {
                const close = text.indexOf("*/", this.i + 2);
                this.i = close < 0 ? text.length : close + 2;
            } else if (isSpace(ch)) {
                this.i++;
            } else if (ch === '"' || ch === "'") {
                this.scanString(ch);
                statement = false;
                prevDot = false;
            } else if (isWord(ch)) {
                const wordStart = this.i;
                const word = this.readWord();
                const lower = word.toLowerCase();
                const call = this.nextNonSpace(this.i) === "(";
                const tagLike = statement && !call && !KEYWORDS.has(lower) && this.looksLikeScriptTag(this.i);
                if (wordStart === this.start) {
                    if (isDigit(ch)) {
                        return this.finish(undefined);
                    }
                    if (call) {
                        return this.finish(this.symbol(prevDot ? "member" : "function"));
                    }
                    if (tagLike) {
                        return this.finish({ kind: "tag", name: `cf${lower}`, start: this.start, end: this.end });
                    }
                    if (scriptTag && this.isAssignment(this.i)) {
                        return this.finish({
                            kind: "attribute",
                            tag: scriptTag,
                            name: this.name,
                            start: this.start,
                            end: this.end,
                        });
                    }
                    return this.finish(undefined);
                }
                if (tagLike) {
                    scriptTag = `cf${lower}`;
                }
                statement = false;
                prevDot = false;
            } else if (ch === ".") {
                this.i++;
                statement = false;
                prevDot = true;
            } else if (ch === ";" || ch === "{" || ch === "}") {
                this.i++;
                statement = true;
                prevDot = false;
                scriptTag = undefined;
            } else {
                this.i++;
                statement = false;
                prevDot = false;
            }
        }
    }

    /**
     * Whether a `#…#` in markup text that starts at `from` is closed by a `#` before any newline,
     * `<` or the end of the text (quoted strings inside are skipped). Well-formed output such as
     * `#dateFormat(now())#` closes on its own line without a tag in between; an unpaired `#` in HTML,
     * CSS or SQL text, or one still being typed, doesn't, so the text after it stays markup.
     */
    private markupExpressionCloses(from: number): boolean {
        const text = this.text;
        let j = from;
        while (j < text.length) {
            const ch = text[j];
            if (ch === "#") {
                return true;
            }
            if (ch === "\n" || ch === "\r" || ch === "<") {
                return false;
            }
            if (ch === '"' || ch === "'") {
                j++;
                while (j < text.length && !(text[j] === ch && text[j + 1] !== ch)) {
                    if (text[j] === "\n" || text[j] === "\r") {
                        return false;
                    }
                    j += text[j] === ch ? 2 : 1;
                }
            }
            j++;
        }
        return false;
    }

    private finish(symbol: DocSymbol | undefined): void {
        this.done = true;
        this.result = symbol;
    }

    private symbol(kind: "function" | "member"): DocSymbol {
        return { kind, name: this.name, start: this.start, end: this.end };
    }

    private readWord(): string {
        const from = this.i;
        while (isWord(this.text[this.i])) {
            this.i++;
        }
        return this.text.slice(from, this.i);
    }

    private nextNonSpace(from: number): string | undefined {
        let j = from;
        while (isSpace(this.text[j])) {
            j++;
        }
        return this.text[j];
    }

    /** `=` but not `==` after optional whitespace. */
    private isAssignment(from: number): boolean {
        let j = from;
        while (isSpace(this.text[j])) {
            j++;
        }
        return this.text[j] === "=" && this.text[j + 1] !== "=";
    }

    /** Whitespace, then an attribute (`name=`), `{`, `;` or a string literal. */
    private looksLikeScriptTag(from: number): boolean {
        const text = this.text;
        if (!isSpace(text[from])) {
            return false;
        }
        let j = from;
        while (isSpace(text[j])) {
            j++;
        }
        const ch = text[j];
        if (ch === "{" || ch === ";" || ch === '"' || ch === "'") {
            return true;
        }
        if (!isWord(ch) || isDigit(ch)) {
            return false;
        }
        while (isWord(text[j])) {
            j++;
        }
        return this.isAssignment(j);
    }

    /** `<!--- … --->`, nested. */
    private skipCfmlComment(): void {
        const text = this.text;
        let depth = 0;
        while (this.i < text.length) {
            if (text.startsWith("<!---", this.i)) {
                depth++;
                this.i += 5;
            } else if (text.startsWith("--->", this.i)) {
                depth--;
                this.i += 4;
                if (depth === 0) {
                    return;
                }
            } else {
                this.i++;
            }
        }
    }

    private isCfTag(): boolean {
        const nameStart = this.i + (this.text[this.i + 1] === "/" ? 2 : 1);
        return /^cf[\w$]/i.test(this.text.slice(nameStart, nameStart + 3));
    }

    /** From `<` of a `<cf…>` or `</cf…>` tag through its `>`. */
    private scanTag(): void {
        const text = this.text;
        const closing = text[this.i + 1] === "/";
        this.i += closing ? 2 : 1;
        const nameStart = this.i;
        const tag = this.readWord().toLowerCase();
        if (nameStart === this.start) {
            return this.finish({ kind: "tag", name: tag, start: this.start, end: this.end });
        }

        if (closing) {
            const close = text.indexOf(">", this.i);
            this.i = close < 0 ? text.length : close + 1;
            if (OUTPUT_TAGS.has(tag)) {
                this.outputDepth = Math.max(0, this.outputDepth - 1);
            }
            return;
        }

        let selfClosing = false;
        if (EXPRESSION_TAGS.has(tag)) {
            this.scanExpression(">");
        } else {
            selfClosing = this.scanAttributes(tag);
        }
        if (this.done || selfClosing) {
            return;
        }

        if (OUTPUT_TAGS.has(tag)) {
            this.outputDepth++;
        } else if (tag === "cfscript") {
            this.scanScript(true);
        }
    }

    /** `name=value` attributes through the tag's `>`; true when the tag ends with `/>`. */
    private scanAttributes(tag: string): boolean {
        const text = this.text;
        while (!this.done && this.i < text.length) {
            if (this.i > this.start) {
                this.finish(undefined);
                return false;
            }

            const ch = text[this.i];
            if (ch === ">") {
                this.i++;
                return false;
            } else if (ch === "/" && text[this.i + 1] === ">") {
                this.i += 2;
                return true;
            } else if (isWord(ch)) {
                const nameStart = this.i;
                this.readWord();
                if (nameStart === this.start) {
                    this.finish(
                        isDigit(ch)
                            ? undefined
                            : { kind: "attribute", tag, name: this.name, start: this.start, end: this.end },
                    );
                    return false;
                }
                if (this.isAssignment(this.i)) {
                    this.i = text.indexOf("=", this.i) + 1;
                    while (isSpace(text[this.i])) {
                        this.i++;
                    }
                    this.scanAttributeValue();
                }
            } else if (ch === '"' || ch === "'") {
                this.scanString(ch);
            } else {
                this.i++;
            }
        }
        return false;
    }

    private scanAttributeValue(): void {
        const text = this.text;
        const ch = text[this.i];
        if (ch === '"' || ch === "'") {
            return this.scanString(ch);
        }
        while (!this.done && this.i < text.length && !isSpace(text[this.i]) && text[this.i] !== ">") {
            if (this.i > this.start) {
                return this.finish(undefined);
            }
            if (text[this.i] === "#" && text[this.i + 1] !== "#") {
                this.i++;
                this.scanExpression("#");
            } else {
                this.i += text[this.i] === "#" ? 2 : 1;
            }
        }
    }

    /** From the opening quote through the closing one; `#…#` inside is an expression. */
    private scanString(quote: string): void {
        const text = this.text;
        this.i++;
        while (!this.done && this.i < text.length) {
            if (this.i > this.start) {
                return this.finish(undefined);
            }

            const ch = text[this.i];
            if (ch === quote) {
                if (text[this.i + 1] !== quote) {
                    this.i++;
                    return;
                }
                this.i += 2;
            } else if (ch === "#") {
                if (text[this.i + 1] === "#") {
                    this.i += 2;
                } else {
                    this.i++;
                    this.scanExpression("#");
                }
            } else {
                this.i++;
            }
        }
    }

    /** An expression through its terminator: `#` for `#…#`, `>` for a CF tag's body. */
    private scanExpression(terminator: string): void {
        const text = this.text;
        let prevDot = false;
        while (!this.done && this.i < text.length) {
            if (this.i > this.start) {
                return this.finish(undefined);
            }

            const ch = text[this.i];
            if (ch === terminator) {
                this.i++;
                return;
            } else if (ch === '"' || ch === "'") {
                this.scanString(ch);
                prevDot = false;
            } else if (isWord(ch)) {
                const wordStart = this.i;
                this.readWord();
                if (wordStart === this.start) {
                    const call = !isDigit(ch) && this.nextNonSpace(this.i) === "(";
                    return this.finish(call ? this.symbol(prevDot ? "member" : "function") : undefined);
                }
                prevDot = false;
            } else if (ch === ".") {
                this.i++;
                prevDot = true;
            } else {
                this.i++;
                if (!isSpace(ch)) {
                    prevDot = false;
                }
            }
        }
    }
}

/** What the word at offset is, or undefined where no hover belongs. scriptOnly: the whole text is CFScript. */
export function resolveSymbol(text: string, offset: number, scriptOnly: boolean): DocSymbol | undefined {
    let start = Math.min(Math.max(offset, 0), text.length);
    let end = start;
    while (start > 0 && isWord(text[start - 1])) {
        start--;
    }
    while (end < text.length && isWord(text[end])) {
        end++;
    }
    if (start === end) {
        return undefined;
    }

    const scanner = new Scanner(text, start, end);
    if (scriptOnly) {
        scanner.scanScript(false);
    } else {
        scanner.scanMarkup();
    }
    return scanner.result;
}

/** Lower-case names of functions defined in text: `function name(` and `<cffunction name="name"`. */
export function definedFunctions(text: string): Set<string> {
    const names = new Set<string>();
    for (const match of text.matchAll(/\bfunction\s+([\w$]+)\s*\(/gi)) {
        names.add(match[1].toLowerCase());
    }
    for (const match of text.matchAll(/<cffunction\b[^>]*?\bname\s*=\s*["']([\w$]+)["']/gi)) {
        names.add(match[1].toLowerCase());
    }
    return names;
}
