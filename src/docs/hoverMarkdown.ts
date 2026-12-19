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

function deprecationLine(deprecated: string): string {
    return `**Deprecated:** ${deprecated}`;
}

/** In a list, a deprecated parameter gets a short marker; an attribute hover already leads with the full sentence. */
function paramLine(param: DocParam, target: string | undefined, markDeprecated = true): string {
    let details = `${param.type}, ${param.required ? "required" : "optional"}`;
    if (param.default !== undefined) {
        details += `, default \`${param.default}\``;
    }
    if (param.aliases?.length) {
        details += `, alias ${param.aliases.map((a) => `\`${a}\``).join(", ")}`;
    }

    let line = `- \`${param.name}\` (${details})`;
    if (param.description) {
        line += ` - ${param.description}`;
    }
    if (needsNewer(target, param.since)) {
        line += ` _(needs Lucee ${neededVersion(param.since, target)})_`;
    }
    if (markDeprecated && param.deprecated) {
        line += " _(deprecated)_";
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
    if (entry.description) {
        lines.push(entry.description);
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
