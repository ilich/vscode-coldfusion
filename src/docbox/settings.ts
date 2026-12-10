import * as path from "path";
import * as vscode from "vscode";

export type DocBoxFormat = "HTML" | "JSON" | "XMI";

/** The commandbox-docbox strategy class for each output format. */
export const STRATEGIES: Record<DocBoxFormat, string> = {
    HTML: "docbox.strategy.api.HTMLAPIStrategy",
    JSON: "docbox.strategy.json.JSONAPIStrategy",
    XMI: "docbox.strategy.uml2tools.XMIStrategy",
};

/**
 * Skips test and installed-dependency folders. Matches a whole path or dotted-name segment, so it works
 * whether DocBox applies it to a file path or a class name, and leaves `modules_app` or `contests` alone.
 */
export const DEFAULT_EXCLUDES = "(^|[/\\\\.])(tests?|testbox|coldbox|modules|node_modules)([/\\\\.]|$)";

export interface DocBoxSettings {
    boxPath: string;
    source: string;
    mapping: string;
    excludes: string;
    outputDir: string;
    format: DocBoxFormat;
    projectTitle: string;
    /** The port the documentation is served on. 0 picks a free port. */
    serverPort: number;
}

/** Must match the defaults of the `cfml.docbox.*` settings in package.json. */
export const DEFAULT_SETTINGS: DocBoxSettings = {
    boxPath: "box",
    source: ".",
    mapping: "",
    excludes: DEFAULT_EXCLUDES,
    outputDir: "docs",
    format: "HTML",
    projectTitle: "",
    serverPort: 0,
};

/** The `cfml.docbox.*` settings for `folder`, or the user and workspace settings without one. */
export function readSettings(folder?: vscode.WorkspaceFolder): DocBoxSettings {
    const config = vscode.workspace.getConfiguration("cfml.docbox", folder?.uri);
    const get = <K extends keyof DocBoxSettings>(key: K) => config.get<DocBoxSettings[K]>(key, DEFAULT_SETTINGS[key]);
    return {
        boxPath: get("boxPath"),
        source: get("source"),
        mapping: get("mapping"),
        excludes: get("excludes"),
        outputDir: get("outputDir"),
        format: get("format"),
        projectTitle: get("projectTitle"),
        serverPort: get("serverPort"),
    };
}

/** Absolute output folder, and for XMI the file inside it (`docbox.uml`). */
export function outputLocation(settings: DocBoxSettings, folderPath: string): { dir: string; file?: string } {
    const dir = path.resolve(folderPath, settings.outputDir);
    return settings.format === "XMI" ? { dir, file: path.join(dir, "docbox.uml") } : { dir };
}

/** `box` turns `\\` into `\`, so every backslash in a value is doubled. */
function boxValue(value: string): string {
    return value.replaceAll("\\", "\\\\");
}

/** Arguments for `box`: "docbox generate" and its options. Values have backslashes doubled. */
export function generateArgs(settings: DocBoxSettings, folderPath: string): string[] {
    const source = path.resolve(folderPath, settings.source);
    const output = outputLocation(settings, folderPath);
    const options: [string, string][] = [
        ["source", source],
        ["mapping", settings.mapping || path.basename(source)],
    ];
    if (settings.excludes) {
        options.push(["excludes", settings.excludes]);
    }

    options.push(["strategy", STRATEGIES[settings.format]]);
    options.push(output.file ? ["strategy-outputFile", output.file] : ["strategy-outputDir", output.dir]);
    options.push(["strategy-projectTitle", settings.projectTitle || path.basename(folderPath)]);
    return ["docbox", "generate", ...options.map(([name, value]) => `${name}=${boxValue(value)}`)];
}
