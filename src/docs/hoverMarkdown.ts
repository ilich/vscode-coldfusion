import * as vscode from "vscode";
import type { DocEntry, DocParam } from "./docsFile";
import { displayVersion, isOlder } from "./luceeVersion";

function needsNewer(target: string | undefined, since: string | undefined): since is string {
    return target !== undefined && since !== undefined && isOlder(target, since);
}

function warning(since: string, target: string): string {
    return `Needs Lucee ${displayVersion(since)}. This project uses Lucee ${target} (server.json).`;
}

function paramLine(param: DocParam, target: string | undefined): string {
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
        line += ` _(needs Lucee ${displayVersion(param.since)})_`;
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

    lines.push(`\`${tag.name}\``, paramLine(param, undefined), `[Lucee documentation](${tag.url})`);
    return markdown(lines);
}
