import * as vscode from "vscode";
import type { DocEntry, DocParam } from "./docsFile";
import { displayVersion, isOlder } from "./luceeVersion";

function needsNewer(target: string | undefined, since: string | undefined): since is string {
    return target !== undefined && since !== undefined && isOlder(target, since);
}

/** The three-part form of since, unless that would not be newer than the target (then the full version). */
export function neededVersion(since: string, target: string | undefined): string {
    const short = displayVersion(since);
    return target !== undefined && !isOlder(target, short) ? since : short;
}

function warning(since: string, target: string): string {
    return `Needs Lucee ${neededVersion(since, target)}. This project uses Lucee ${target} (server.json).`;
}

/** The "Needs Lucee …" warning when since is newer than the target Lucee version, otherwise undefined. */
export function versionWarning(since: string | undefined, target: string | undefined): string | undefined {
    return needsNewer(target, since) ? warning(since, target!) : undefined;
}

/** "**Deprecated:** <advice>", without repeating a leading "Deprecated" or "**Deprecated**" from the docs. */
function deprecationLine(deprecated: string): string {
    const lead = /^\*{0,2}deprecated\*{0,2}(?=\W|$)/i.exec(deprecated);
    return lead ? `**Deprecated**${deprecated.slice(lead[0].length)}` : `**Deprecated:** ${deprecated}`;
}

/**
 * The description without the deprecation text, which the hover already shows above it. The text may sit anywhere
 * in the description, and the sync joins sentences with a space where the description has a line break.
 */
function withoutDeprecation(description: string | undefined, deprecated: string | undefined): string | undefined {
    if (!description || !deprecated) {
        return description;
    }

    const pattern = deprecated
        .split(/\s+/)
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s+");
    const match = new RegExp(pattern).exec(description);
    if (!match) {
        return description;
    }

    const before = description.slice(0, match.index).trimEnd();
    const after = description.slice(match.index + match[0].length).replace(/^[\s;]+/, "");
    return [before, after].filter(Boolean).join(" ") || undefined;
}

/**
 * In a list, a deprecated parameter gets a short marker next to its name (a description can run to several
 * paragraphs); an attribute hover leads with the full sentence instead and drops it from the description.
 */
function paramLine(param: DocParam, target: string | undefined, inList = true): string {
    let details = `${param.type}, ${param.required ? "required" : "optional"}`;
    if (param.default !== undefined) {
        details += `, default \`${param.default}\``;
    }
    if (param.aliases?.length) {
        details += `, alias ${param.aliases.map((a) => `\`${a}\``).join(", ")}`;
    }

    const marker = inList && param.deprecated ? " _(deprecated)_" : "";
    let line = `- \`${param.name}\`${marker} (${details})`;
    const description = inList ? param.description : withoutDeprecation(param.description, param.deprecated);
    if (description) {
        line += ` - ${description}`;
    }
    if (needsNewer(target, param.since)) {
        line += ` _(needs Lucee ${neededVersion(param.since, target)})_`;
    }
    return line;
}

function markdown(lines: string[]): vscode.MarkdownString {
    return new vscode.MarkdownString(lines.join("\n\n"));
}

export function entryMarkdown(entry: DocEntry, target: string | undefined): vscode.MarkdownString {
    const lines: string[] = [];
    if (needsNewer(target, entry.since)) {
        lines.push(warning(entry.since, target!));
    }
    if (entry.deprecated) {
        lines.push(deprecationLine(entry.deprecated));
    }

    lines.push("```cfml\n" + entry.syntax + "\n```");
    const description = withoutDeprecation(entry.description, entry.deprecated);
    if (description) {
        lines.push(description);
    }
    if (entry.since) {
        lines.push(`Introduced in Lucee ${displayVersion(entry.since)}`);
    }
    if (entry.params.length > 0) {
        lines.push(entry.params.map((p) => paramLine(p, target)).join("\n"));
    }
    if (entry.returns) {
        lines.push(`**Returns:** ${entry.returns}`);
    }

    lines.push(`[Lucee documentation](${entry.url})`);
    return markdown(lines);
}

export function attributeMarkdown(tag: DocEntry, param: DocParam, target: string | undefined): vscode.MarkdownString {
    const lines: string[] = [];
    if (needsNewer(target, param.since)) {
        lines.push(warning(param.since, target!));
    }
    if (param.deprecated) {
        lines.push(deprecationLine(param.deprecated));
    }

    lines.push(`\`${tag.name}\``, paramLine(param, undefined, false), `[Lucee documentation](${tag.url})`);
    return markdown(lines);
}
