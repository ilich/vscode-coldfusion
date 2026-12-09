// The text of DocBox comments: a full skeleton for a declaration, or the tag lines an existing
// comment lacks. Both use VS Code snippet syntax, with numbered "Description" placeholders.
import type { Declaration } from "./declarations";

const PLACEHOLDER = "Description";

/** Escapes text so a snippet inserts it literally. */
function escapeSnippet(text: string): string {
    return text.replace(/[$}\\]/g, "\\$&");
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `comment` documents argument `name`, as `@param name …` or `@name …` (case-insensitive). */
export function isArgumentDocumented(comment: string, name: string): boolean {
    const escaped = escapeRegExp(name);
    return new RegExp(`@param\\s+${escaped}(?=\\s|$)|@${escaped}(?=\\s|$)`, "im").test(comment);
}

function needsReturn(decl: Declaration): boolean {
    return decl.kind === "function" && decl.returnType?.toLowerCase() !== "void";
}

/** Tag lines (without the ` * ` prefix) for `decl`, numbering placeholders from `firstStop`. */
function tagLines(decl: Declaration, firstStop: number, comment = ""): string[] {
    let stop = firstStop;
    const lines: string[] = [];
    for (const arg of decl.arguments) {
        if (!isArgumentDocumented(comment, arg.name)) {
            lines.push(`@param ${escapeSnippet(arg.name)} \${${stop++}:${PLACEHOLDER}}`);
        }
    }

    if (needsReturn(decl) && !/@returns?(?=\s|$)/im.test(comment)) {
        lines.push(`@return \${${stop++}:${PLACEHOLDER}}`);
    }

    return lines;
}

/** A full doc comment snippet (VS Code snippet syntax) for `decl`, each line after the first prefixed by `indent`. */
export function docCommentSnippet(decl: Declaration | undefined, indent: string): string {
    const body: string[] = [];
    let stop = 1;
    if (!decl?.hasHint) {
        body.push(`\${${stop++}:${PLACEHOLDER}}`);
    }

    const tags = decl && decl.kind === "function" ? tagLines(decl, stop) : [];
    if (body.length > 0 && tags.length > 0) {
        body.push("");
    }

    body.push(...tags);
    const lines = body.map((line) => `${indent} *${line === "" ? "" : " " + line}`);
    return ["/**", ...lines, `${indent} */`].join("\n");
}

/** Snippet lines (without leading ` * `) for what `decl.docComment` lacks: `@param` per undocumented argument, then `@return`. */
export function missingDocLines(decl: Declaration): string[] {
    return decl.kind === "function" ? tagLines(decl, 1, decl.docComment?.text ?? "") : [];
}
