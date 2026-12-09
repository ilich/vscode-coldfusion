import { spawn } from "child_process";
import type * as vscode from "vscode";

export interface BoxResult {
    exitCode: number | null;
    /** Everything `box` printed (stdout and stderr), with ANSI codes stripped. */
    output: string;
    cancelled: boolean;
    /** The executable wasn't found. */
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
        const child = spawn(boxPath, args, { cwd, shell: false, env: process.env, detached: posix });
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

        const onData = (data: Buffer) => {
            const text = stripAnsi(data.toString());
            output += text;
            onOutput(text);
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
        child.on("error", (error: NodeJS.ErrnoException) => {
            finish({ exitCode: null, notFound: error.code === "ENOENT" });
        });
        child.on("close", (code) => finish({ exitCode: code, notFound: false }));

        const subscription = token?.onCancellationRequested(() => {
            cancelled = true;
            try {
                if (posix && child.pid !== undefined) {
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
