// The tokens of a parse. Every character of the text belongs to exactly one token, so joining the
// tokens' text gives back the input (the parse is lossless).

/** What a token is. Trivia (whitespace, line breaks and comments) are tokens too. */
export type TokenKind =
    | "whitespace"
    | "newline"
    | "lineComment"
    | "blockComment"
    | "docComment"
    | "cfmlComment"
    | "text"
    | "identifier"
    | "keyword"
    | "number"
    | "stringQuote"
    | "stringText"
    | "hash"
    | "operator"
    | "punctuation"
    | "tagOpen"
    | "tagName"
    | "tagClose"
    | "attributeName"
    | "unquotedValue"
    | "error";

/** A run of characters `[start, end)`, in UTF-16 code units. */
export interface Token {
    kind: TokenKind;
    start: number;
    end: number;
}

/** True for the token kinds that carry no meaning: whitespace, line breaks and comments. */
export function isTrivia(kind: TokenKind): boolean {
    return (
        kind === "whitespace" ||
        kind === "newline" ||
        kind === "lineComment" ||
        kind === "blockComment" ||
        kind === "docComment" ||
        kind === "cfmlComment"
    );
}
