// A fake CommandBox `box` executable for tests: a Node script that records each call and answers
// according to a JSON config next to it. POSIX only (it relies on a shebang).
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** How the fake answers a call, keyed by its first two arguments ("docbox generate") or "default". */
export interface FakeBoxReply {
    /** Printed to stdout. */
    output?: string;
    /** Prints this many numbered lines. */
    lines?: number;
    /** Waits this long (ms) before exiting. */
    sleep?: number;
    exit?: number;
    /** Writes an index.html into the folder given by strategy-outputDir. */
    writeIndex?: boolean;
}

export interface FakeBoxCall {
    args: string[];
    cwd: string;
}

const SCRIPT = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "fake-box.json"), "utf8"));
const reply = config[args.slice(0, 2).join(" ")] || config.default || {};
if (reply.output) process.stdout.write(reply.output);
for (let i = 0; i < (reply.lines || 0); i++) process.stdout.write("line " + i + "\\n");
if (reply.writeIndex) {
    const dir = args.find((a) => a.startsWith("strategy-outputDir=")).slice("strategy-outputDir=".length);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
}
setTimeout(() => process.exit(reply.exit || 0), reply.sleep || 0);
`;

export class FakeBox {
    public readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-box-"));
    public readonly path = path.join(this.dir, "box");

    constructor(replies: Record<string, FakeBoxReply> = {}) {
        fs.writeFileSync(this.path, SCRIPT, { mode: 0o755 });
        this.reply(replies);
    }

    public reply(replies: Record<string, FakeBoxReply>): void {
        fs.writeFileSync(path.join(this.dir, "fake-box.json"), JSON.stringify(replies));
    }

    public calls(): FakeBoxCall[] {
        const log = path.join(this.dir, "calls.jsonl");
        if (!fs.existsSync(log)) {
            return [];
        }

        return fs
            .readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line));
    }

    public dispose(): void {
        fs.rmSync(this.dir, { recursive: true, force: true });
    }
}
