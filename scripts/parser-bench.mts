// Benchmarks the CFML parser against the performance targets of the design
// (docs/superpowers/specs/2027-01-01-cfml-parser-and-language-server-design.md, "Performance
// targets"): a full parse of a 2,000-line file under 20 ms, of a 20,000-line file under 200 ms,
// and a re-parse after one keystroke under 5 ms.
//
// Usage (after `tsc -p ./`; `pnpm run bench:parser` does both):
//   node scripts/parser-bench.mts [--gate-incremental] [--runs <n>]
//
// Every input is generated here, from the parser test fixtures (resources/test/parser/files) or
// from code, so the benchmark needs no network. It prints the median and 95th percentile of each
// case and exits with 1 when a gated median misses its target. The keystroke cases are printed
// but not gated unless `--gate-incremental` is given (or PARSER_BENCH_GATE_INCREMENTAL=1 is set):
// an incremental re-parse re-parses only the block or tag around the edit, but shifts the offsets
// of everything after it, so its time depends on the machine more than a full parse's does.
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { ROOT, loadParser, luceeTags } from "./parser-runtime.mts";
import type { ParseResult, SourceKind } from "./parser-runtime.mts";

const parser = loadParser();
const tags = luceeTags(parser);
const options = { tags };

const FILES = path.join(ROOT, "resources", "test", "parser", "files");

function lineCount(text: string): number {
    let lines = 1;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) {
            lines++;
        }
    }
    return lines;
}

/** The template fixtures (`.cfm`), one after another, repeated until the text has `lines` lines. */
function templateOf(lines: number): string {
    const parts = fs
        .readdirSync(FILES)
        .filter((name) => name.endsWith(".cfm"))
        .sort()
        .map((name) => fs.readFileSync(path.join(FILES, name), "utf8").replace(/\s*$/, "\n"));
    const out: string[] = [];
    let count = 0;
    for (let k = 0; count < lines; k++) {
        const part = parts[k % parts.length];
        out.push(part);
        count += lineCount(part) - 1;
    }
    return out.join("");
}

/** One function of a script component, about 24 lines, with `i` in its names. */
function scriptFunction(i: number): string {
    return `
    /**
     * Totals the lines of order ${i}.
     * @order the order
     */
    public numeric function total${i}(required struct order, numeric taxRate = 0.2) {
        var net = 0;
        for (var line in arguments.order.lines) {
            if (line.qty > 0 && !line.isFree) {
                net += line.price * line.qty;
            } else if (line.qty < 0) {
                throw(type = "InvalidQuantity", message = "Line #line.id# has a negative quantity");
            }
        }
        var labels = arguments.order.lines.map((line) => "#line.name# (#line.qty#)");
        var summary = { count: arrayLen(labels), "net": net, names: labels.toList(", ") };
        switch (arguments.order.status ?: "new") {
            case "paid":
                summary.paid = true;
                break;
            default:
                summary.paid = false;
        }
        try {
            variables.log.info("order ${i}: " & serializeJSON(summary));
        } catch (any e) {
            rethrow;
        }
        return net * (1 + arguments.taxRate);
    }
`;
}

/** A script component with enough functions for `lines` lines. */
function scriptComponentOf(lines: number): string {
    const out = ['component accessors="true" extends="BaseModel" {\n    property name="log";\n'];
    let count = 3;
    for (let i = 0; count < lines; i++) {
        const f = scriptFunction(i);
        out.push(f);
        count += lineCount(f) - 1;
    }
    out.push("}\n");
    return out.join("");
}

/** A tag component: the functions of UserService.cfc, renamed and repeated, for `lines` lines. */
function tagComponentOf(lines: number): string {
    const text = fs.readFileSync(path.join(FILES, "UserService.cfc"), "utf8");
    const open = text.indexOf("<cffunction");
    const close = text.lastIndexOf("</cfcomponent>");
    const head = text.slice(0, open);
    const functions = text.slice(open, close);
    const out = [head];
    let count = lineCount(head);
    for (let i = 0; count < lines; i++) {
        const part = functions.replace(/name="(\w+)" access/g, `name="$1${i}" access`);
        out.push(part);
        count += lineCount(part) - 1;
    }
    out.push("</cfcomponent>\n");
    return out.join("");
}

/** A script component on one line of at least `size` characters, as a minifier writes it. */
function minifiedOf(size: number): string {
    const out = ['component accessors="true" { property name="log"; '];
    let length = out[0].length;
    for (let i = 0; length < size; i++) {
        // Doc comments are dropped; nothing in the functions depends on a line break.
        const f = scriptFunction(i)
            .replace(/\/\*\*[\s\S]*?\*\//, "")
            .replace(/\s*\n\s*/g, " ");
        out.push(f);
        length += f.length;
    }
    out.push("}");
    return out.join("");
}

/** A script component whose functions each hold a tag island, for `lines` lines. */
function tagIslandsOf(lines: number): string {
    const out = ["component {\n"];
    let count = 2;
    for (let i = 0; count < lines; i++) {
        out.push(
            `    function render${i}(item) {\n        \`\`\`<cfif item.id GT ${i}><cfoutput>#item.name# is "${i}"</cfoutput></cfif>\`\`\`\n        return "done";\n    }\n`,
        );
        count += 4;
    }
    out.push("}\n");
    return out.join("");
}

/**
 * A script on one line of at least `size` characters: tag islands with strings, and strings
 * between them (each island narrows the region, which a line-end cache must survive).
 */
function islandsOnOneLineOf(size: number): string {
    const out: string[] = [];
    let length = 0;
    for (let i = 0; length < size; i++) {
        const part = `\`\`\`<cfset a${i} = 'x'>\`\`\` y${i} = 'a'; `;
        out.push(part);
        length += part.length;
    }
    return out.join("");
}

/** A template that calls `lines / 2` distinct custom tags, each with a body. */
function customTagsOf(lines: number): string {
    const out = ['<cfimport prefix="ui" taglib="/tags">\n'];
    for (let i = 0; i < lines / 2; i++) {
        out.push(
            i % 2 === 0
                ? `<cf_widget${i} title="Widget ${i}" count="#items.len()#"><b>${i}</b></cf_widget${i}>\n<br>\n`
                : `<ui:panel${i} id="p${i}" open=true>Panel ${i}</ui:panel${i}>\n<hr>\n`,
        );
    }
    return out.join("");
}

interface Stats {
    median: number;
    p95: number;
}

function stats(samples: number[]): Stats {
    const sorted = [...samples].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
    return { median: at(0.5), p95: at(0.95) };
}

function time(run: () => unknown): number {
    const start = performance.now();
    run();
    return performance.now() - start;
}

interface Case {
    name: string;
    text: string;
    kind: SourceKind;
    target: number;
}

interface Row {
    name: string;
    size: string;
    errors: number;
    stats: Stats;
    target: number;
    gated: boolean;
}

/** Full parses of `c.text`, after a warm-up. */
function benchParse(c: Case, runs: number): Row {
    let result: ParseResult | undefined;
    for (let k = 0; k < 3; k++) {
        result = parser.parse(c.text, c.kind, options);
    }
    const samples: number[] = [];
    for (let k = 0; k < runs; k++) {
        samples.push(time(() => parser.parse(c.text, c.kind, options)));
    }
    const lines = lineCount(c.text);
    return {
        name: c.name,
        size: `${lines.toLocaleString("en")} ${lines === 1 ? "line" : "lines"}, ${Math.round(c.text.length / 1024).toLocaleString("en")} KB`,
        errors: result?.errors.length ?? 0,
        stats: stats(samples),
        target: c.target,
        gated: true,
    };
}

/**
 * Types `typed` one character at a time at `at`, then deletes it again with backspace, calling
 * `reparse()` after each keystroke with the previous result, as the editor does.
 */
function benchKeystrokes(name: string, text: string, kind: SourceKind, at: number, typed: string, gated: boolean): Row {
    let result = parser.parse(text, kind, options);
    const samples: number[] = [];
    const keystroke = (change: { start: number; end: number; text: string }) => {
        const previous = result;
        samples.push(
            time(() => {
                result = parser.reparse(previous, [change], options);
            }),
        );
    };
    for (let round = 0; round < 2; round++) {
        for (let k = 0; k < typed.length; k++) {
            keystroke({ start: at + k, end: at + k, text: typed[k] });
        }
        for (let k = typed.length; k > 0; k--) {
            keystroke({ start: at + k - 1, end: at + k, text: "" });
        }
    }
    if (result.text !== text) {
        throw new Error(`${name}: the edit session didn't restore the text`);
    }
    // The first round warms up.
    const measured = samples.slice(samples.length / 2);
    return {
        name,
        size: `${lineCount(text).toLocaleString("en")} lines, ${measured.length} keystrokes`,
        errors: result.errors.length,
        stats: stats(measured),
        target: 5,
        gated,
    };
}

function main(): void {
    const { values } = parseArgs({
        options: {
            "gate-incremental": { type: "boolean", default: false },
            runs: { type: "string", default: "30" },
        },
    });
    const gateIncremental = values["gate-incremental"] || process.env.PARSER_BENCH_GATE_INCREMENTAL === "1";
    const runs = Math.max(5, Number.parseInt(values.runs, 10) || 30);

    const cases: Case[] = [
        { name: "template", text: templateOf(2_000), kind: "template", target: 20 },
        { name: "script component", text: scriptComponentOf(2_000), kind: "component", target: 20 },
        { name: "tag component", text: tagComponentOf(2_000), kind: "template", target: 20 },
        { name: "template", text: templateOf(20_000), kind: "template", target: 200 },
        { name: "script component", text: scriptComponentOf(20_000), kind: "component", target: 200 },
        { name: "tag component", text: tagComponentOf(20_000), kind: "template", target: 200 },
        // No target of its own: a 1 MB file is the size of a 20,000-line one.
        { name: "minified script, one line", text: minifiedOf(1024 * 1024), kind: "component", target: 200 },
        { name: "tag islands in script", text: tagIslandsOf(20_000), kind: "component", target: 200 },
        { name: "tag islands in script, one line", text: islandsOnOneLineOf(1024 * 1024), kind: "script", target: 200 },
        { name: "distinct custom tags", text: customTagsOf(20_000), kind: "template", target: 200 },
    ];
    const rows: Row[] = [];
    for (const c of cases) {
        rows.push(benchParse(c, c.target <= 20 ? runs * 2 : runs));
    }

    // Typing a statement, then deleting it, near the top, in the middle and near the end of a
    // 20,000-line file: an incremental re-parse costs more the earlier the edit, so the worst
    // position is what is gated.
    const positions: [string, number][] = [
        ["top", 0.02],
        ["middle", 0.5],
        ["end", 0.98],
    ];
    const sessions: { name: string; text: string; kind: SourceKind; anchor: string; typed: string }[] = [
        {
            name: "script component",
            text: scriptComponentOf(20_000),
            kind: "component",
            anchor: "        var net = 0;\n",
            typed: "        local.rate = arguments.taxRate * 100;\n",
        },
        {
            name: "template",
            text: templateOf(20_000),
            kind: "template",
            anchor: "<cfoutput>",
            typed: '<cfif x GT 1><p class="a">#x#</p></cfif>',
        },
    ];
    for (const session of sessions) {
        const measured: Row[] = [];
        for (const [where, fraction] of positions) {
            const found = session.text.indexOf(session.anchor, Math.floor(session.text.length * fraction));
            const at =
                (found >= 0 ? found : session.text.lastIndexOf(session.anchor)) +
                (session.kind === "template" ? session.anchor.length : 0);
            measured.push(
                benchKeystrokes(
                    `keystroke, ${session.name}, ${where}`,
                    session.text,
                    session.kind,
                    at,
                    session.typed,
                    false,
                ),
            );
        }
        rows.push(...measured);
        // The gate: the position with the slowest median.
        const worst = measured.reduce((a, b) => (b.stats.median > a.stats.median ? b : a));
        rows.push({
            ...worst,
            name: `keystroke, ${session.name}, worst (${worst.name.split(", ").pop()})`,
            gated: gateIncremental,
        });
    }

    const header = ["case", "size", "errors", "median ms", "p95 ms", "target ms", "result"];
    const table = rows.map((row) => {
        const ok = row.stats.median < row.target;
        return [
            row.name,
            row.size,
            String(row.errors),
            row.stats.median.toFixed(2),
            row.stats.p95.toFixed(2),
            `< ${row.target}`,
            ok ? "ok" : row.gated ? "MISSED" : "missed (not gated)",
        ];
    });
    const widths = header.map((h, k) => Math.max(h.length, ...table.map((r) => r[k].length)));
    const line = (cells: string[]) => `| ${cells.map((cell, k) => cell.padEnd(widths[k])).join(" | ")} |`;
    console.log(`Node ${process.version}, ${runs} runs a case (${runs * 2} for the 2,000-line files)`);
    console.log(line(header));
    console.log(`|${widths.map((w) => "-".repeat(w + 2)).join("|")}|`);
    for (const cells of table) {
        console.log(line(cells));
    }
    const missed = rows.filter((row) => row.gated && row.stats.median >= row.target);
    if (!gateIncremental) {
        console.log("The keystroke cases are not gated; pass --gate-incremental to gate them.");
    }
    if (missed.length > 0) {
        console.log(`${missed.length} median(s) missed the target.`);
        process.exitCode = 1;
    } else {
        console.log("Every gated median is within its target.");
    }
}

main();
