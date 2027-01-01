// Error recovery across the parser: cut and damaged versions of the fixture files, deep nesting,
// garbage and huge unclosed constructs. Random inputs come from a seeded generator; the seed is
// in each test's name, so a failure can be reproduced.

import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LineIndex, parse, type ParseResult, type SourceKind } from "../index";
import { MAX_DEPTH } from "../internal";
import { LUCEE_TAGS, checkInvariants, count, declarations, fixtures, swallowedFrom } from "./helpers";

/** mulberry32: a small seeded generator of numbers in [0, 1). */
function random(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function parseChecked(text: string, kind: SourceKind, what: string): ParseResult {
    let result: ParseResult;
    try {
        result = parse(text, kind, { tags: LUCEE_TAGS });
    } catch (error) {
        assert.fail(`${what}: parse threw ${String(error)}`);
    }
    try {
        checkInvariants(result);
    } catch (error) {
        assert.fail(`${what}: ${(error as Error).message}`);
    }
    return result;
}

describe("recovery: cut fixtures", () => {
    const SEED = 7001;
    it(`parses every prefix at a line end and at 50 random offsets (seed ${SEED})`, () => {
        const next = random(SEED);
        for (const file of fixtures()) {
            const cuts = new Set<number>();
            for (let i = file.text.indexOf("\n"); i >= 0; i = file.text.indexOf("\n", i + 1)) {
                cuts.add(i);
                cuts.add(i + 1);
            }
            for (let k = 0; k < 50; k++) {
                cuts.add(Math.floor(next() * (file.text.length + 1)));
            }
            for (const cut of cuts) {
                parseChecked(file.text.slice(0, cut), file.kind, `${file.name} cut at ${cut}`);
            }
        }
    });
});

// "At most 3 errors per edit" is a sampled property: this test checks a seeded sample of
// deletions. An exhaustive scan of every single-character deletion of the fixtures exceeds it, or
// loses a declaration, in about 0.33 % of cases (66 of 20,281 on 2027-01-01).
describe("recovery: one deleted character", () => {
    const SEED = 7002;
    const PER_FILE = 40;
    it(`keeps the declarations it didn't touch and gives at most 3 errors (seed ${SEED})`, () => {
        const next = random(SEED);
        const failures: string[] = [];
        for (const file of fixtures()) {
            const before = declarations(parseChecked(file.text, file.kind, file.name));
            for (let k = 0; k < PER_FILE; k++) {
                const at = Math.floor(next() * file.text.length);
                const text = file.text.slice(0, at) + file.text.slice(at + 1);
                const what = `${file.name} without ${JSON.stringify(file.text[at])} at ${at}`;
                const result = parseChecked(text, file.kind, what);
                if (result.errors.length > 3) {
                    failures.push(
                        `${what}: ${result.errors.length} errors: ${result.errors.map((e) => `${e.code}@${e.start} ${e.message}`).join("; ")}`,
                    );
                }
                const line = new LineIndex(file.text).positionAt(at).line;
                const swallowed = swallowedFrom(result);
                const kept = before.filter(
                    (d) =>
                        !(d.start <= at && at < d.end) &&
                        !d.lines.has(line) &&
                        (d.start < at ? d.start : d.start - 1) < swallowed,
                );
                const after = count(declarations(result).map((d) => d.key));
                for (const [key, n] of count(kept.map((d) => d.key))) {
                    if ((after.get(key) ?? 0) < n) {
                        failures.push(`${what}: lost ${key}`);
                    }
                }
            }
        }
        assert.deepEqual(failures, []);
    });
});

describe("recovery: deep nesting", () => {
    const N = 10_000;
    const cases: [string, string, SourceKind][] = [
        ["( … )", `x = ${"(".repeat(N)}1${")".repeat(N)};`, "script"],
        ["[ … ]", `x = ${"[".repeat(N)}1${"]".repeat(N)};`, "script"],
        ["{ … }", `${"{".repeat(N)}x = 1;${"}".repeat(N)}`, "script"],
        ["<cfif x>", `${"<cfif x>".repeat(N)}y${"</cfif>".repeat(N)}`, "template"],
    ];
    for (const [name, text, kind] of cases) {
        it(`reports ${N} nested ${name} as one tooDeep error`, () => {
            const result = parseChecked(text, kind, name);
            assert.deepEqual(
                result.errors.map((e) => e.code),
                ["tooDeep"],
            );
            assert.ok(MAX_DEPTH < N);
        });
    }

    it("handles 10,000 levels that mix statements, tags and expressions", () => {
        const mixed: [string, string, SourceKind][] = [
            ["if and parens", `${"if (a) { x = (".repeat(N)}1${");}".repeat(N)}`, "script"],
            ["if with double parens", `${"if ((a)) {".repeat(N)}${"}".repeat(N)}`, "script"],
            [
                "cfif around cfscript",
                `${"<cfif a><cfscript>if (b) {".repeat(N)}${"}</cfscript></cfif>".repeat(N)}`,
                "template",
            ],
            ["closures in calls", `${"f(function() { g(".repeat(N)}1${"); })".repeat(N)};`, "script"],
            [
                "tags around an expression",
                `${"<cfif a>".repeat(N)}<cfoutput>#${"f(".repeat(N)}1${")".repeat(N)}#</cfoutput>${"</cfif>".repeat(N)}`,
                "template",
            ],
        ];
        for (const [name, text, kind] of mixed) {
            const result = parseChecked(text, kind, name);
            assert.ok(
                result.errors.some((e) => e.code === "tooDeep"),
                `${name}: ${result.errors.map((e) => e.code).join(" ")}`,
            );
            assert.equal(result.errors.filter((e) => e.code === "tooDeep").length, 1, name);
        }
    });
});

describe("recovery: garbage", () => {
    const SEED = 7003;
    const ALPHABET = `<>/#"'(){}[];:=.,!?&|+-*^%\\\`\r\n\t cfsetifoutputscriptfunctioncomponent${"\uD83D\uDE00"}`;
    it(`parses 50 random strings of 10 KB and round-trips them (seed ${SEED})`, () => {
        const next = random(SEED);
        for (let k = 0; k < 50; k++) {
            let text = "";
            while (text.length < 10_000) {
                const r = next();
                if (r < 0.15) {
                    text += String.fromCharCode(Math.floor(next() * 256));
                } else if (r < 0.2) {
                    text += [
                        "<cfset ",
                        "<cfif ",
                        "</cfif>",
                        "<cfscript>",
                        "</cfscript>",
                        "<cfoutput>",
                        "```",
                        "function(",
                        "component {",
                        "#",
                    ][Math.floor(next() * 10)];
                } else {
                    text += ALPHABET[Math.floor(next() * ALPHABET.length)];
                }
            }
            const kind: SourceKind = (["template", "script", "component"] as const)[k % 3];
            const result = parseChecked(text, kind, `random string ${k} (${kind}, seed ${SEED})`);
            assert.equal(result.tokens.map((t) => text.slice(t.start, t.end)).join(""), text);
        }
    });

    it("reports one error for a file that is one unclosed string of 100 KB", () => {
        const content = "lorem ipsum #dolor# sit amet, ".repeat(3400).replace(/#/g, "##");
        const script = parseChecked(`x = "${content}`, "script", "script string");
        assert.deepEqual(
            script.errors.map((e) => e.code),
            ["unclosed"],
        );
        const lines = "lorem ipsum dolor sit amet\n".repeat(3800);
        const tag = parseChecked(`<cfset x = "${lines}`, "template", "cfset string");
        assert.deepEqual(
            tag.errors.map((e) => e.code),
            ["unclosed"],
        );
        // A quoted attribute value with no closing quote anywhere ends at its line end (one
        // error), and the start tag is then not closed; the next line is text, but its start
        // tag's error may be a second one. Two is the honest bound.
        const attribute = parseChecked(`<cfhttp url="${lines}`, "template", "attribute string");
        assert.ok(attribute.errors.length <= 2, attribute.errors.map((e) => e.message).join("; "));
    });
});

describe("recovery: regressions", () => {
    it("sizes the prescan budget on the whole file, even when the first prescan is in a tag island", () => {
        const body = 'x = "a" & f("b", (c) => c + 1);\n'.repeat(20_000);
        // The island's string makes the first prescan run inside the island's narrowed region.
        for (const text of [`\`\`\`<cfset z = "q">\`\`\`\n${body}`, body]) {
            const result = parseChecked(text, "script", "island first");
            assert.deepEqual(result.errors, []);
            assert.equal(result.degraded, undefined);
        }
    });

    it("reads a misspelled component header in linear time", () => {
        const started = Date.now();
        for (const kind of ["component", "script", "template"] as const) {
            const text = `foo x=${"aaaaaaaaaa=".repeat(2000)}b!{\n}`;
            parseChecked(text, kind, kind);
        }
        assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
    });

    it("doesn't count free-body tags left open toward the depth limit", () => {
        const param = '<cfparam name="a" default="1">\n';
        const valid: [string, string][] = [
            ["600 then an end tag", `${param.repeat(600)}</cfparam>`],
            ["2,000 then an end tag", `${param.repeat(2000)}</cfparam>`],
            ["an end tag in a comment", `${param.repeat(600)}<!--- </cfparam> --->`],
            ["a longer end tag name", `${param.repeat(600)}<cfparamx></cfparamx>`],
            ["then a closed one", `${'<cfhttp url="u">\n'.repeat(600)}<cfhttp url="v">x</cfhttp>`],
            ["inside cfoutput", `<cfoutput>${param.repeat(700)}</cfparam></cfoutput>`],
            ["free tags, then unclosed ones", `${param.repeat(2000)}${'<cfquery name="q">x'.repeat(1000)}`],
        ];
        for (const [label, text] of valid) {
            assert.deepEqual(parseChecked(text, "template", label).errors, [], label);
        }
        // Lucee rejects `</cfparam>` once cfoutput closed the cfparams: the stray end tag is the only error.
        const stray = parseChecked(`<cfoutput>${param.repeat(700)}</cfoutput></cfparam>`, "template", "stray");
        assert.deepEqual(
            stray.errors.map((e) => e.code),
            ["strayEndTag"],
        );
        // Real nesting past the limit is still too deep, once.
        for (const [open, close] of [
            ['<cfquery name="q">', "</cfquery>"],
            ["<cfoutput>", "</cfoutput>"],
            ["<cfif x>", "</cfif>"],
        ]) {
            const nested = `${open.repeat(600)}x${close.repeat(600)}`;
            assert.deepEqual(
                parseChecked(nested, "template", open).errors.map((e) => e.code),
                ["tooDeep"],
                open,
            );
        }
    });

    it("parses a script of many tag islands with attributes in linear time", () => {
        const islands = (tag: string): string =>
            Array.from({ length: 16_000 }, (_, i) => `x${i} = 1;\n\`\`\`${tag}\`\`\``).join("\n");
        const started = performance.now();
        parseChecked(islands("<cfset a = 1>"), "script", "cfset islands");
        const baseline = performance.now() - started;
        const next = performance.now();
        parseChecked(islands('<cfparam name="a" default="1"/>'), "script", "cfparam islands");
        const elapsed = performance.now() - next;
        // Quadratic was 1.75 s at this size, against about 55 ms for the baseline.
        assert.ok(elapsed < 10 * baseline + 500, `${elapsed.toFixed(0)} ms, baseline ${baseline.toFixed(0)} ms`);
    });

    /** How long a parse of `text` takes, in ms, after the checks of `parseChecked()`. */
    function timed(text: string, kind: SourceKind, what: string): number {
        const started = performance.now();
        parseChecked(text, kind, what);
        return performance.now() - started;
    }

    it("parses tag islands with strings on one long line in linear time", () => {
        const unit = "```<cfset a='x'>``` y = 'a'; ";
        const baseline = timed(`${unit}\n`.repeat(20_000), "script", "one island a line");
        const text = unit.repeat(20_000);
        const elapsed = timed(text, "script", "islands on one line");
        assert.deepEqual(parse(text, "script", { tags: LUCEE_TAGS }).errors, []);
        // Quadratic was 5.8 s at this size (580 KB), against about 80 ms for the baseline.
        assert.ok(elapsed < 10 * baseline + 500, `${elapsed.toFixed(0)} ms, baseline ${baseline.toFixed(0)} ms`);
    });

    it("parses many unclosed block comments in linear time", () => {
        for (const [kind, unclosed, closed] of [
            ["template", "<cfset x = 1 /* note >\n", "<cfset x = 1 /* note */>\n"],
            ["template", "<cfoutput>#x /* #</cfoutput>\n", "<cfoutput>#x /* */#</cfoutput>\n"],
            ["script", "```<cfset x = 1 /* n>``` y = 1;\n", "```<cfset x = 1 /* n */>``` y = 1;\n"],
        ] as const) {
            const baseline = timed(closed.repeat(20_000), kind, closed);
            const elapsed = timed(unclosed.repeat(20_000), kind, unclosed);
            // Quadratic was about 6 s for each at this size, against about 50 ms for the baseline.
            assert.ok(
                elapsed < 10 * baseline + 500,
                `${JSON.stringify(unclosed)}: ${elapsed.toFixed(0)} ms, baseline ${baseline.toFixed(0)} ms`,
            );
        }
    });

    it("parses many distinct free-body tags in linear time", () => {
        const n = 40_000;
        const time = (text: string): number => {
            const started = performance.now();
            parseChecked(text, "template", "distinct names");
            return performance.now() - started;
        };
        const baseline = time('<cf_x a="1">\n'.repeat(n));
        const distinct = time(Array.from({ length: n }, (_, i) => `<cf_x${i} a="1">`).join("\n"));
        // Quadratic was 7.9 s at this size, against about 60 ms for the baseline.
        assert.ok(distinct < 10 * baseline + 500, `${distinct.toFixed(0)} ms, baseline ${baseline.toFixed(0)} ms`);
    });
});
