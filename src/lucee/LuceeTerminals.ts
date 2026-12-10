import * as vscode from "vscode";

/** What the Lucee commands need from VS Code's terminals, so tests can replace it. */
export interface TerminalHost {
    create(options: vscode.TerminalOptions): vscode.Terminal;
    /** Fires when a terminal closes. */
    onDidClose: vscode.Event<vscode.Terminal>;
    /** Fires when a command run through shell integration ends. */
    onDidEndExecution: vscode.Event<vscode.TerminalShellExecutionEndEvent>;
    onDidChangeShellIntegration: vscode.Event<vscode.TerminalShellIntegrationChangeEvent>;
}

export const windowTerminals: TerminalHost = {
    create: (options) => vscode.window.createTerminal(options),
    onDidClose: vscode.window.onDidCloseTerminal,
    onDidEndExecution: vscode.window.onDidEndTerminalShellExecution,
    onDidChangeShellIntegration: vscode.window.onDidChangeTerminalShellIntegration,
};

/** Ctrl+C: what stops `box server start --console`. */
export const INTERRUPT = "\u0003";

/** One terminal per workspace folder, reused like the Python extension's "Run Python File in Terminal". */
interface FolderTerminal {
    terminal: vscode.Terminal;
    /** The running `box server start --console`, when shell integration reported it. */
    execution?: vscode.TerminalShellExecution;
    /** True from start until the command ends (or, without shell integration, until stop). */
    running: boolean;
}

export class LuceeTerminals implements vscode.Disposable {
    private readonly terminals = new Map<string, FolderTerminal>();
    private readonly subscriptions: vscode.Disposable[];

    constructor(
        private readonly host: TerminalHost = windowTerminals,
        /** How long to wait for a new terminal's shell integration before typing the command instead. */
        private readonly shellIntegrationTimeoutMs = 3000,
    ) {
        this.subscriptions = [
            host.onDidClose((terminal) => {
                for (const [key, entry] of this.terminals) {
                    if (entry.terminal === terminal) {
                        this.terminals.delete(key);
                    }
                }
            }),
            host.onDidEndExecution((event) => {
                for (const entry of this.terminals.values()) {
                    if (entry.execution === event.execution) {
                        entry.execution = undefined;
                        entry.running = false;
                    }
                }
            }),
        ];
    }

    /** True when this folder's server was started in its terminal and is still running there. */
    public isRunning(folder: vscode.WorkspaceFolder): boolean {
        return this.terminals.get(folder.uri.toString())?.running ?? false;
    }

    /** Shows the folder's terminal, if it has one. */
    public show(folder: vscode.WorkspaceFolder): void {
        this.terminals.get(folder.uri.toString())?.terminal.show();
    }

    /** Shows the folder's terminal (creating it) and runs `executable args…` in it. */
    public async run(folder: vscode.WorkspaceFolder, executable: string, args: string[]): Promise<void> {
        const key = folder.uri.toString();
        let entry = this.terminals.get(key);
        if (!entry) {
            const terminal = this.host.create({ name: `Lucee: ${folder.name}`, cwd: folder.uri });
            entry = { terminal, running: false };
            this.terminals.set(key, entry);
        }

        entry.terminal.show();
        entry.running = true;
        const shellIntegration = await this.shellIntegration(entry.terminal);
        if (shellIntegration) {
            entry.execution = shellIntegration.executeCommand(executable, args);
        } else {
            entry.terminal.sendText([quote(executable), ...args].join(" "));
        }
    }

    /** Sends Ctrl+C to the folder's terminal. False when nothing runs there. */
    public interrupt(folder: vscode.WorkspaceFolder): boolean {
        const entry = this.terminals.get(folder.uri.toString());
        if (!entry?.running) {
            return false;
        }

        entry.terminal.show();
        entry.terminal.sendText(INTERRUPT, false);
        // Without shell integration nothing reports the end, so assume Ctrl+C stopped it.
        if (!entry.execution) {
            entry.running = false;
        }

        return true;
    }

    public dispose(): void {
        for (const subscription of this.subscriptions) {
            subscription.dispose();
        }
    }

    private shellIntegration(terminal: vscode.Terminal): Promise<vscode.TerminalShellIntegration | undefined> {
        if (terminal.shellIntegration || this.shellIntegrationTimeoutMs <= 0) {
            return Promise.resolve(terminal.shellIntegration);
        }

        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                subscription.dispose();
                resolve(terminal.shellIntegration);
            }, this.shellIntegrationTimeoutMs);
            const subscription = this.host.onDidChangeShellIntegration((event) => {
                if (event.terminal === terminal) {
                    clearTimeout(timer);
                    subscription.dispose();
                    resolve(event.shellIntegration);
                }
            });
        });
    }
}

/** Quotes an executable path for the shell when it needs it, for terminals without shell integration. */
export function quote(executable: string, platform: NodeJS.Platform = process.platform): string {
    if (/^[\w./\\:+-]+$/.test(executable)) {
        return executable;
    }

    // PowerShell, VS Code's default on Windows, runs a quoted path only after the call operator.
    return platform === "win32" ? `& "${executable}"` : `'${executable.replaceAll("'", "'\\''")}'`;
}
