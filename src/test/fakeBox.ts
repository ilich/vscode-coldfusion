// A fake CommandBox `box` executable for tests: a Node script that records each call and answers
// according to a JSON config next to it. POSIX only (it relies on a shebang).
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * How the fake answers a call, keyed by its first two arguments ("docbox generate") or "default".
 * A list gives one reply per call with that key, in order; the last one repeats.
 */
export interface FakeBoxReply {
    /** Printed to stdout. */
    output?: string;
    /** Hex-encoded byte chunks written to stdout 30 ms apart, to split characters and escape codes. */
    chunks?: string[];
    /** Prints this many numbered lines. */
    lines?: number;
    /** Waits this long (ms) before exiting. */
    sleep?: number;
    exit?: number;
    /** Writes index.html and overview-summary.html, like DocBox's HTML output, into strategy-outputDir. */
    writeIndex?: boolean;
    /** Like real DocBox: fails when the strategy-outputDir folder doesn't exist. */
    requireOutputDir?: boolean;
}

export interface FakeBoxCall {
    args: string[];
    cwd: string;
}

const SCRIPT = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const key = args.slice(0, 2).join(" ");
const log = path.join(__dirname, "calls.jsonl");
const earlier = fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").split("\\n").filter((l) => l && JSON.parse(l).args.slice(0, 2).join(" ") === key).length
    : 0;
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "fake-box.json"), "utf8"));
const entry = config[key] || config.default || {};
const reply = Array.isArray(entry) ? entry[Math.min(earlier, entry.length - 1)] : entry;
if (reply.output) process.stdout.write(reply.output);
for (let i = 0; i < (reply.lines || 0); i++) process.stdout.write("line " + i + "\\n");
const outputDir = (args.find((a) => a.startsWith("strategy-outputDir=")) || "=").split("=").slice(1).join("=");
if (reply.requireOutputDir && !fs.existsSync(outputDir)) {
    process.stdout.write("Invalid configuration; output directory not found\\n");
    process.exitCode = 1;
    return;
}
if (reply.writeIndex) {
    const dir = outputDir;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
    fs.writeFileSync(path.join(dir, "overview-summary.html"), "<html></html>");
}
const chunks = (reply.chunks || []).slice();
const next = () => {
    if (chunks.length > 0) {
        process.stdout.write(Buffer.from(chunks.shift(), "hex"));
        setTimeout(next, 30);
    } else {
        // Not process.exit(): on Linux it drops stdout that a slow reader hasn't taken yet.
        setTimeout(() => (process.exitCode = reply.exit || 0), reply.sleep || 0);
    }
};
next();
`;

export class FakeBox {
    public readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-box-"));
    public readonly path = path.join(this.dir, "box");

    constructor(replies: Record<string, FakeBoxReply | FakeBoxReply[]> = {}) {
        fs.writeFileSync(this.path, SCRIPT, { mode: 0o755 });
        this.reply(replies);
    }

    public reply(replies: Record<string, FakeBoxReply | FakeBoxReply[]>): void {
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
