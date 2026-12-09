import { type ChildProcess, spawn } from "child_process";
import type * as vscode from "vscode";

export interface BoxResult {
    exitCode: number | null;
    /** Everything `box` printed (stdout and stderr), with ANSI codes stripped. */
    output: string;
    cancelled: boolean;
    /** The executable wasn't found or couldn't be started (the reason is in `output`). */
    notFound: boolean;
}

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(ESC + "\\[[0-9;?]*[A-Za-z]", "g");
/** The start of a color code cut off at the end of a chunk. */
const PARTIAL_ANSI = new RegExp(ESC + "(?:\\[[0-9;?]*)?$");

export function stripAnsi(text: string): string {
    return text.replace(ANSI, "");
}

/** CommandBox's answer when the commandbox-docbox module isn't installed. */
export function isDocBoxMissing(output: string): boolean {
    // The echoed command can contain quotes of its own, so match up to the end of the line.
    return /Command "docbox generate[^\n]*" cannot be resolved/.test(stripAnsi(output));
}

/** Cancel functions of the `box` processes still running. */
const running = new Set<() => void>();

/**
 * Runs `box` with `args` (no shell, so values are passed exactly) in `cwd`, streaming its output.
 * Cancelling kills it: on POSIX the whole process group, because `box` starts a JVM.
 */
export function runBox(
    boxPath: string,
    args: string[],
    cwd: string,
    onOutput: (text: string) => void,
    token?: vscode.CancellationToken,
): Promise<BoxResult> {
    return new Promise((resolve) => {
        const posix = process.platform !== "win32";
        let output = "";
        let cancelled = false;
        let settled = false;
        const finish = (result: Omit<BoxResult, "output" | "cancelled">) => {
            if (!settled) {
                settled = true;
                subscription?.dispose();
                running.delete(cancel);
                resolve({ ...result, output, cancelled });
            }
        };

        const print = (text: string) => {
            output += text;
            onOutput(text);
        };

        let child: ChildProcess;
        try {
            // windowsHide: no console window pops up while box runs.
            child = spawn(boxPath, args, { cwd, shell: false, env: process.env, detached: posix, windowsHide: true });
        } catch (error) {
            // An empty path, or a .cmd/.bat file on Windows (spawn refuses those without a shell).
            print(`${(error as Error).message}\n`);
            resolve({ exitCode: null, output, cancelled: false, notFound: true });
            return;
        }

        // A chunk can end in the middle of a color code: hold that part back until the next chunk.
        const decoder = (stream: NodeJS.ReadableStream | null) => {
            let pending = "";
            stream?.setEncoding("utf8");
            stream?.on("data", (data: string) => {
                const text = pending + data;
                const partial = PARTIAL_ANSI.exec(text);
                pending = partial ? partial[0] : "";
                print(stripAnsi(partial ? text.slice(0, partial.index) : text));
            });
            stream?.on("end", () => pending && print(pending));
        };
        decoder(child.stdout);
        decoder(child.stderr);
        child.on("error", (error: NodeJS.ErrnoException) => {
            // ENOENT: not found; EACCES: a folder or a file that isn't executable.
            print(`${error.message}\n`);
            finish({ exitCode: null, notFound: error.code === "ENOENT" || error.code === "EACCES" });
        });
        child.on("close", (code) => finish({ exitCode: code, notFound: false }));

        const cancel = () => {
            cancelled = true;
            try {
                const kill = child.pid === undefined ? undefined : killCommand(process.platform, child.pid);
                if (kill) {
                    spawn(kill[0], kill[1], { windowsHide: true });
                } else if (posix && child.pid !== undefined) {
                    process.kill(-child.pid, "SIGTERM");
                } else {
                    child.kill();
                }
            } catch {
                // Already gone.
            }
        };
        running.add(cancel);
        const subscription = token?.onCancellationRequested(cancel);
    });
}

/**
 * On Windows, the command that ends `pid` and its children: CommandBox's launcher starts a separate
 * JVM that `child.kill()` would leave running. Elsewhere undefined: the process group is killed instead.
 */
export function killCommand(platform: NodeJS.Platform, pid: number): [string, string[]] | undefined {
    return platform === "win32" ? ["taskkill", ["/pid", String(pid), "/T", "/F"]] : undefined;
}

/** Stops every running `box`, for example when the extension deactivates. */
export function stopAllBox(): void {
    for (const cancel of [...running]) {
        cancel();
    }
}
