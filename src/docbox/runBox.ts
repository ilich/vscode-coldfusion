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

const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;?]*[A-Za-z]", "g");

export function stripAnsi(text: string): string {
    return text.replace(ANSI, "");
}

/** CommandBox's answer when the commandbox-docbox module isn't installed. */
export function isDocBoxMissing(output: string): boolean {
    return /Command "docbox generate[^"]*" cannot be resolved/.test(stripAnsi(output));
}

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

        const onData = (data: Buffer) => print(stripAnsi(data.toString()));
        child.stdout?.on("data", onData);
        child.stderr?.on("data", onData);
        child.on("error", (error: NodeJS.ErrnoException) => {
            // ENOENT: not found; EACCES: a folder or a file that isn't executable.
            print(`${error.message}\n`);
            finish({ exitCode: null, notFound: error.code === "ENOENT" || error.code === "EACCES" });
        });
        child.on("close", (code) => finish({ exitCode: code, notFound: false }));

        const subscription = token?.onCancellationRequested(() => {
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
        });
    });
}

/**
 * On Windows, the command that ends `pid` and its children: CommandBox's launcher starts a separate
 * JVM that `child.kill()` would leave running. Elsewhere undefined: the process group is killed instead.
 */
export function killCommand(platform: NodeJS.Platform, pid: number): [string, string[]] | undefined {
    return platform === "win32" ? ["taskkill", ["/pid", String(pid), "/T", "/F"]] : undefined;
}
