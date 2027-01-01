// Incremental re-parsing: `reparse()` must give exactly what `parse()` gives for the new text,
// after any edit, while a keystroke inside a function re-parses only that function.

import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    parse,
    reparse,
    type FunctionDeclaration,
    type Node,
    type ParseResult,
    type SourceKind,
    type Tag,
    type TextChange,
    walk,
} from "../index";
import {
    setParseHookForTesting,
    setPrescanBudgetForTesting,
    setReparseHookForTesting,
    setSpliceFaultForTesting,
    type ReparseInfo,
} from "../internal";
import { LUCEE_TAGS, checkInvariants, dump, fixtures } from "./helpers";

const OPTIONS = { tags: LUCEE_TAGS };

/** A seeded PRNG (mulberry32), so a failing edit can be replayed from the seed in the test name. */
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

/** Characters an edit inserts: mostly what code is made of, with the ones that change structure. */
const CHARACTERS = [
    ..."abcdefghijklmnopqrstuvwxyz",
    ..."ABCXYZ0123456789",
    ..."      \t\n\n\n\r\n",
    ...`"'#<>{}()[];,.=+-*/!&|?:\`_$`,
    "😀",
];

const WORDS = [
    "x",
    "value",
    "function",
    "if",
    "else",
    "var",
    "return",
    "component",
    "cfif",
    "cfset",
    "cfoutput",
    "/cfif",
    "cfscript",
    "static",
    "try",
    "catch",
    "for",
    "while",
    "new",
    "#",
    '"',
    "{",
    "}",
    "",
];

const LINES = [
    'var total = arguments.price * 2 + len("abc");',
    'if (x > 1) { writeOutput("#x#"); } else { y = [1, 2]; }',
    "<cfif x GT 1><cfset y = x></cfif>",
    '<cfoutput>#name# is "#value#"</cfoutput>',
    "local.items = arrayMap(items, function(item) { return item * 2; });",
    "/* a comment */ x = { a: 1, b: 'two' };",
    "<!--- a comment ---> <cfset a = b>",
    "function helper(required string name) { return name; }",
];

function pick<T>(next: () => number, items: readonly T[]): T {
    return items[Math.floor(next() * items.length)];
}

/** A random edit of `text`, as the changes to apply one after another (typing is one per key). */
function randomEdit(next: () => number, text: string): { description: string; steps: TextChange[] } {
    const at = Math.floor(next() * (text.length + 1));
    const kind = next();
    if (kind < 0.35) {
        const c = pick(next, CHARACTERS);
        return { description: `insert ${JSON.stringify(c)} at ${at}`, steps: [{ start: at, end: at, text: c }] };
    }
    if (kind < 0.6) {
        let end = Math.min(text.length, at + Math.floor(next() * 11));
        // Never split a surrogate pair: that is no edit an editor makes.
        const start = isLowSurrogate(text, at) ? at - 1 : at;
        if (isLowSurrogate(text, end)) {
            end++;
        }
        return { description: `delete [${start}, ${end})`, steps: [{ start, end, text: "" }] };
    }
    if (kind < 0.85) {
        let start = at;
        while (start > 0 && /\w/.test(text[start - 1])) {
            start--;
        }
        let end = at;
        while (end < text.length && /\w/.test(text[end])) {
            end++;
        }
        const word = pick(next, WORDS);
        return {
            description: `replace [${start}, ${end}) with ${JSON.stringify(word)}`,
            steps: [{ start, end, text: word }],
        };
    }
    const line = `\n${pick(next, LINES)}`;
    const start = isLowSurrogate(text, at) ? at - 1 : at;
    const steps: TextChange[] = [];
    for (let k = 0; k < line.length; k++) {
        steps.push({ start: start + k, end: start + k, text: line[k] });
    }
    return { description: `type ${JSON.stringify(line)} at ${start}`, steps };
}

function isLowSurrogate(text: string, i: number): boolean {
    const c = text.charCodeAt(i);
    return c >= 0xdc00 && c <= 0xdfff;
}

function apply(text: string, change: TextChange): string {
    return text.slice(0, change.start) + change.text + text.slice(change.end);
}

/** Asserts that `incremental` is exactly the full parse of its text. */
function assertSameAsFull(incremental: ParseResult, kind: SourceKind, message: () => string): void {
    const full = parse(incremental.text, kind, OPTIONS);
    const text = incremental.text;
    assert.equal(incremental.crashed, undefined, message());
    assert.deepStrictEqual(dump(incremental.root, text), dump(full.root, text), message());
    assert.deepStrictEqual(incremental.tokens, full.tokens, message());
    assert.deepStrictEqual(incremental.errors, full.errors, message());
    // The dump leaves offsets out: compare the trees with them.
    assert.deepStrictEqual(incremental.root, full.root, message());
    assert.equal(incremental.degraded, full.degraded, message());
    assert.equal(incremental.lineIndex.lineCount, full.lineIndex.lineCount, message());
    for (let offset = 0; offset <= text.length; offset += 61) {
        assert.deepEqual(incremental.lineIndex.positionAt(offset), full.lineIndex.positionAt(offset), message());
    }
}

/** Records what each reparse parsed while `run` runs. */
function watchReparses<T>(run: (infos: ReparseInfo[]) => T): T {
    const infos: ReparseInfo[] = [];
    setReparseHookForTesting((info) => infos.push(info));
    try {
        return run(infos);
    } finally {
        setReparseHookForTesting(undefined);
    }
}

describe("reparse: random edits match a full parse", () => {
    const EDITS = 200;
    /** Edits in a chain before starting again from the file, so most edits hit nearly valid code. */
    const CHAIN = 20;
    let total = 0;
    let regions = 0;
    let index = 0;
    for (const file of fixtures()) {
        const seed = 9000 + index++;
        it(`${file.name}: ${EDITS} random edits (seed ${seed})`, () => {
            const next = random(seed);
            watchReparses((infos) => {
                let result = parse(file.text, file.kind, OPTIONS);
                for (let edit = 0; edit < EDITS; edit++) {
                    if (edit % CHAIN === 0) {
                        result = parse(file.text, file.kind, OPTIONS);
                    }
                    const { description, steps } = randomEdit(next, result.text);
                    for (let step = 0; step < steps.length; step++) {
                        const expected = apply(result.text, steps[step]);
                        result = reparse(result, [steps[step]], OPTIONS);
                        assert.equal(result.text, expected);
                        assertSameAsFull(
                            result,
                            file.kind,
                            () => `${file.name}, seed ${seed}, edit ${edit} (${description}), step ${step}`,
                        );
                    }
                }
                total += infos.length;
                regions += infos.filter((info) => info.region !== undefined).length;
            });
        });
    }

    it("re-parses a region, not the whole file, for many of the edits", (t) => {
        t.diagnostic(`${regions} of ${total} reparses re-parsed a region`);
        assert.ok(regions > total / 4, `only ${regions} of ${total} reparses re-parsed a region`);
    });
});

/** A large script component: the functions of the fixture, many times over. */
function largeScriptComponent(): string {
    const functions: string[] = [];
    for (let k = 0; k < 150; k++) {
        functions.push(`
    /** Function ${k}. */
    public numeric function compute${k}(required numeric a, numeric b = 2) {
        var total = 0;
        for (var i = 1; i <= arguments.a; i++) {
            if (i mod 2 == 0) {
                total += i * arguments.b;
            } else {
                total -= len("item #i#");
            }
        }
        return total;
    }
`);
    }
    return `component accessors="true" {\n    property name="name" type="string";\n${functions.join("")}}\n`;
}

/** A large tag component: cffunctions with tag bodies. */
function largeTagComponent(): string {
    const functions: string[] = [];
    for (let k = 0; k < 120; k++) {
        functions.push(`
    <cffunction name="compute${k}" access="public" returntype="numeric" output="false">
        <cfargument name="a" type="numeric" required="true">
        <cfset var total = 0>
        <cfloop from="1" to="#arguments.a#" index="i">
            <cfif i MOD 2 EQ 0>
                <cfset total = total + i>
            <cfelse>
                <cfset total = total - len("item #i#")>
            </cfif>
        </cfloop>
        <cfreturn total>
    </cffunction>
`);
    }
    return `<cfcomponent displayname="Large" output="false">\n${functions.join("")}</cfcomponent>\n`;
}

const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'" };

/**
 * The edits of typing `line` at `at` as an editor does it: an opening bracket or quote inserts
 * its closer too, and typing a closer that is already there moves over it.
 */
function keystrokes(line: string, at: number): TextChange[] {
    const edits: TextChange[] = [];
    let typed = "";
    let cursor = 0;
    for (const c of line) {
        if (typed[cursor] === c && (c === ")" || c === "]" || c === "}" || c === '"' || c === "'")) {
            cursor++;
            continue;
        }
        const text = c in CLOSERS ? c + CLOSERS[c] : c;
        edits.push({ start: at + cursor, end: at + cursor, text });
        typed = typed.slice(0, cursor) + text + typed.slice(cursor);
        cursor++;
    }
    assert.equal(typed, line);
    return edits;
}

/** Types `line` at `at`, checking each keystroke against a full parse. */
function typeLine(
    start: ParseResult,
    kind: SourceKind,
    at: number,
    line: string,
): { result: ParseResult; infos: ReparseInfo[]; times: number[] } {
    return watchReparses((infos) => {
        let result = start;
        const times: number[] = [];
        const edits = keystrokes(line, at);
        for (let k = 0; k < edits.length; k++) {
            const began = performance.now();
            result = reparse(result, [edits[k]], OPTIONS);
            times.push(performance.now() - began);
            assertSameAsFull(result, kind, () => `keystroke ${k} of ${JSON.stringify(line)}`);
        }
        return { result, infos, times };
    });
}

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

describe("reparse: what the splice assumes", () => {
    it("finds only offsets in the numbers of nodes", () => {
        // shiftTree() shifts every number in a node: each must be an offset into the text.
        for (const file of fixtures()) {
            const result = parse(file.text, file.kind, OPTIONS);
            walk(result.root, (node) => {
                for (const [key, value] of Object.entries(node)) {
                    if (typeof value === "number") {
                        assert.ok(
                            key === "start" || key === "end" || key.endsWith("Start") || key.endsWith("End"),
                            `${file.name}: ${node.kind}.${key} is a number but not an offset`,
                        );
                        assert.ok(
                            value >= 0 && value <= file.text.length,
                            `${file.name}: ${node.kind}.${key} = ${value}`,
                        );
                    }
                }
            });
        }
    });

    it("keeps the line index right after a reparse", () => {
        const text = largeTagComponent().replace(/\n/g, "\r\n");
        let result = parse(text, "template", OPTIONS);
        const at = text.indexOf("<cfreturn", text.indexOf('name="compute50"'));
        result = reparse(result, [{ start: at, end: at, text: "<cfset a = 1>\r\n\r\n        " }], OPTIONS);
        const full = parse(result.text, "template", OPTIONS);
        assert.equal(result.lineIndex.lineCount, full.lineIndex.lineCount);
        for (let offset = 0; offset <= result.text.length; offset += 97) {
            assert.deepEqual(result.lineIndex.positionAt(offset), full.lineIndex.positionAt(offset));
        }
    });
});

describe("reparse: regions", () => {
    for (const [name, kind, text, marker, line] of [
        [
            "a script component",
            "component",
            largeScriptComponent(),
            "compute75(",
            '\n        var message = "total: " & total & len(arguments[1]) & {a: [1, 2]}.a[1];',
        ],
        [
            "a tag component",
            "template",
            largeTagComponent(),
            'name="compute75"',
            '\n        <cfset var message = "total: #total#" & len(arguments[1])>',
        ],
    ] as const) {
        it(`typing inside a function of ${name} re-parses under 10% of it`, (t) => {
            const before = parse(text, kind, OPTIONS);
            checkInvariants(before);
            assert.deepEqual(before.errors, []);
            // Type on a new line after the function's first line, with the brackets and quotes
            // an editor closes as they are typed.
            const at = text.indexOf("\n", text.indexOf(marker));
            const { result, infos, times } = typeLine(before, kind, at, line);
            assert.equal(infos.length, keystrokes(line, at).length);
            for (const info of infos) {
                assert.ok(info.region !== undefined, "a keystroke parsed the whole file");
                assert.ok(
                    info.reparsedLength < text.length / 10,
                    `re-parsed ${info.reparsedLength} of ${text.length} characters`,
                );
            }
            const fullTimes: number[] = [];
            for (let k = 0; k < 5; k++) {
                const began = performance.now();
                parse(result.text, kind, OPTIONS);
                fullTimes.push(performance.now() - began);
            }
            t.diagnostic(
                `${text.length} characters, ${text.split("\n").length} lines: keystroke median ` +
                    `${median(times).toFixed(3)} ms (max ${Math.max(...times).toFixed(3)} ms), ` +
                    `full parse median ${median(fullTimes).toFixed(3)} ms`,
            );
        });
    }

    it("typing in the middle of a large template re-parses under 10% of it", () => {
        // The template fixtures, repeated: typing right after a `<cfoutput>` start tag, on its
        // line, re-parses only that tag.
        const parts = fixtures()
            .filter((file) => file.name.endsWith(".cfm"))
            .map((file) => file.text.replace(/\s*$/, "\n"));
        let text = "";
        for (let k = 0; text.split("\n").length < 3000; k++) {
            text += parts[k % parts.length];
        }
        const before = parse(text, "template", OPTIONS);
        assert.deepEqual(before.errors, []);
        const marker = "<cfoutput>";
        const at = text.indexOf(marker, text.length / 2) + marker.length;
        const line = '<cfif x GT 1><p class="a">#x#</p></cfif>';
        const { infos } = typeLine(before, "template", at, line);
        assert.equal(infos.length, keystrokes(line, at).length);
        for (const info of infos) {
            assert.ok(info.region !== undefined, "a keystroke parsed the whole file");
            assert.ok(
                info.reparsedLength < text.length / 10,
                `re-parsed ${info.reparsedLength} of ${text.length} characters`,
            );
        }
    });

    it("takes a tag region after more free-body tags than the tree may nest", () => {
        // Free-body tags left open are on the parser's stack but not around the region in the
        // tree: they don't count towards the depth limit.
        const text = '<cfparam name="a">\n'.repeat(600) + "<cfif a>\n<cfoutput>#a#</cfoutput>\n</cfif>\n";
        const before = parse(text, "template", OPTIONS);
        assert.deepEqual(before.errors, []);
        const at = text.indexOf("<cfoutput>") + "<cfoutput>".length;
        const { infos } = typeLine(before, "template", at, "<p>#b#</p>");
        for (const info of infos) {
            assert.equal(info.region?.kind, "tag");
        }
    });

    it("keeps the nodes outside the region", () => {
        const text = largeScriptComponent();
        const before = parse(text, "component", OPTIONS);
        const functions = (result: ParseResult): FunctionDeclaration[] => {
            const found: FunctionDeclaration[] = [];
            walk(result.root, (node) => {
                if (node.kind === "FunctionDeclaration") {
                    found.push(node);
                }
            });
            return found;
        };
        const old = functions(before);
        const at = text.indexOf("var total", text.indexOf("compute75("));
        const after = reparse(before, [{ start: at, end: at, text: "x = 1; " }], OPTIONS);
        assertSameAsFull(after, "component", () => "after the edit");
        const now = functions(after);
        assert.equal(now.length, old.length);
        for (let k = 0; k < now.length; k++) {
            // The edited function is the same node too: only its body was parsed again.
            assert.equal(now[k], old[k], `function ${k} is a new node`);
        }
        assert.notEqual(now[75].body, undefined);
        assert.equal(now[76].start, text.indexOf("/** Function 76.") + 7);
    });

    it("keeps the tags outside the region", () => {
        const text = largeTagComponent();
        const before = parse(text, "template", OPTIONS);
        const tags = (result: ParseResult): Tag[] => {
            const found: Tag[] = [];
            walk(result.root, (node: Node) => {
                if (node.kind === "Tag" && node.name === "cffunction") {
                    found.push(node);
                }
            });
            return found;
        };
        const old = tags(before);
        const at = text.indexOf("<cfreturn", text.indexOf('name="compute10"'));
        const after = reparse(before, [{ start: at, end: at, text: "<cfset x = 1>" }], OPTIONS);
        assertSameAsFull(after, "template", () => "after the edit");
        const now = tags(after);
        assert.equal(now[9], old[9]);
        assert.equal(now[11], old[11]);
        assert.notEqual(now[10], old[10], "the edited cffunction was parsed again");
    });

    it("parses the whole file when an edit deletes a }", () => {
        const text = largeScriptComponent();
        const before = parse(text, "component", OPTIONS);
        const at = text.indexOf("}", text.indexOf("compute75("));
        watchReparses((infos) => {
            const after = reparse(before, [{ start: at, end: at + 1, text: "" }], OPTIONS);
            assert.equal(infos.length, 1);
            assert.equal(infos[0].region, undefined, "the region lost its }");
            assert.equal(infos[0].reparsedLength, text.length - 1);
            assertSameAsFull(after, "component", () => "after deleting }");
        });
    });

    it("parses the whole file after a degraded parse", () => {
        const text = largeScriptComponent();
        setParseHookForTesting((ctx) => setPrescanBudgetForTesting(ctx, 10));
        let before: ParseResult;
        try {
            before = parse(text, "component", OPTIONS);
        } finally {
            setParseHookForTesting(undefined);
        }
        assert.equal(before.degraded, true);
        const at = text.indexOf("var total", text.indexOf("compute75("));
        watchReparses((infos) => {
            const after = reparse(before, [{ start: at, end: at, text: "x" }], OPTIONS);
            assert.equal(infos[0].region, undefined);
            assertSameAsFull(after, "component", () => "after the edit");
        });
    });

    it("parses the whole file when the region would change what the text before it means", () => {
        // An unclosed string before the function: whether it closes depends on every quote after it.
        const text = `x = "abc\nfunction f() {\n    y = 1;\n}\n`;
        const before = parse(text, "script", OPTIONS);
        const at = text.indexOf("y = 1");
        watchReparses((infos) => {
            const after = reparse(before, [{ start: at, end: at, text: '"' }], OPTIONS);
            assert.equal(infos[0].region, undefined);
            assertSameAsFull(after, "script", () => "after the edit");
        });
    });

    it("parses the whole file when a tag body gains an end tag of a tag around it", () => {
        const text = `<cfoutput>\n<cfif a>\n    x\n</cfif>\nrest\n</cfoutput>\n`;
        const before = parse(text, "template", OPTIONS);
        const at = text.indexOf("    x") + 5;
        watchReparses((infos) => {
            const after = reparse(before, [{ start: at, end: at, text: "</cfoutput>" }], OPTIONS);
            // Neither the cfif nor the cfoutput around it ends where it did.
            assert.equal(infos[0].region, undefined);
            assertSameAsFull(after, "template", () => "after the edit");
        });
    });

    it("re-parses a block in cfscript, or the cfscript", () => {
        const text = `<cfoutput>\n<cfscript>\n    a = 1;\n    function f() {\n        return 1;\n    }\n</cfscript>\n</cfoutput>\n`;
        watchReparses((infos) => {
            let result = parse(text, "template", OPTIONS);
            const inFunction = text.indexOf("return");
            result = reparse(result, [{ start: inFunction, end: inFunction, text: "x = 2; " }], OPTIONS);
            assertSameAsFull(result, "template", () => "in the function");
            assert.equal(infos[0].region?.kind, "block");
            const inScript = result.text.indexOf("a = 1");
            result = reparse(result, [{ start: inScript, end: inScript + 1, text: "b" }], OPTIONS);
            assertSameAsFull(result, "template", () => "in the script");
            // The cfscript tag, which grew by the 7 characters typed in the function.
            const end = text.indexOf("</cfscript>") + "</cfscript>".length + 7;
            assert.deepEqual(infos[1].region, { kind: "tag", start: text.indexOf("<cfscript>"), end });
        });
    });

    it("parses the whole file when the edited tag holds a cfimport", () => {
        // The prefix counts for the rest of the file: a region that adds one isn't read alone.
        const text = `<cfoutput>\n<cfimport prefix="ui" taglib="/tags">\n</cfoutput>\n<ui:button>\n`;
        const before = parse(text, "template", OPTIONS);
        const at = text.indexOf("</cfoutput>");
        watchReparses((infos) => {
            const after = reparse(before, [{ start: at, end: at, text: "x" }], OPTIONS);
            assert.equal(infos[0].region, undefined);
            assertSameAsFull(after, "template", () => "after the edit");
        });
    });

    it("parses the whole file when a used-up result is reparsed again", () => {
        const text = largeScriptComponent();
        const before = parse(text, "component", OPTIONS);
        const at = text.indexOf("var total", text.indexOf("compute75("));
        const first = reparse(before, [{ start: at, end: at, text: "x = 1; " }], OPTIONS);
        assertSameAsFull(first, "component", () => "the first reparse");
        // `before` was used up: a second reparse of it (a race in a caller) must still be right.
        watchReparses((infos) => {
            const again = reparse(before, [{ start: at, end: at, text: "y" }], OPTIONS);
            assert.equal(again.text, apply(text, { start: at, end: at, text: "y" }));
            assert.equal(infos[0].region, undefined);
            assertSameAsFull(again, "component", () => "the second reparse of the same result");
        });
    });

    it("marks the result it consumed as superseded, and only that one", () => {
        const text = largeScriptComponent();
        const before = parse(text, "component", OPTIONS);
        assert.equal(before.superseded, undefined);
        const at = text.indexOf("var total", text.indexOf("compute75("));
        const after = reparse(before, [{ start: at, end: at, text: "x = 1; " }], OPTIONS);
        assert.equal(before.superseded, true, "the splice changed its tree");
        assert.equal(before.root, after.root);
        assert.equal(after.superseded, undefined);
        // A reparse that falls back to a full parse changes nothing in `previous`.
        const brace = after.text.indexOf("}", after.text.indexOf("compute75("));
        watchReparses((infos) => {
            const full = reparse(after, [{ start: brace, end: brace + 1, text: "" }], OPTIONS);
            assert.equal(infos[0].region, undefined);
            assert.equal(after.superseded, undefined, "a full parse doesn't mark it");
            assert.notEqual(full.root, after.root);
            assertSameAsFull(after, "component", () => "the previous result, still whole");
        });
    });

    it("stays right after a splice that throws part-way", () => {
        const text = largeScriptComponent();
        const before = parse(text, "component", OPTIONS);
        const at = text.indexOf("var total", text.indexOf("compute75("));
        setSpliceFaultForTesting(() => {
            throw new Error("a bug in the splice");
        });
        let broken: ParseResult;
        try {
            broken = reparse(before, [{ start: at, end: at, text: "x = 1; " }], OPTIONS);
        } finally {
            setSpliceFaultForTesting(undefined);
        }
        assertSameAsFull(broken, "component", () => "the reparse whose splice threw");
        // `before` was changed half-way: reparsing it, or the result, is still right.
        const again = reparse(before, [{ start: at, end: at, text: "y" }], OPTIONS);
        assertSameAsFull(again, "component", () => "a reparse of the half-changed result");
        const next = reparse(broken, [{ start: at, end: at, text: "z" }], OPTIONS);
        assertSameAsFull(next, "component", () => "a reparse of the fallback's result");
    });

    it("applies an insertion and a deletion at the same offset to the previous text", () => {
        const text = largeScriptComponent();
        const at = text.indexOf("var total", text.indexOf("compute75("));
        // Insert "abc" at `at` and delete the two characters after it ("va"), both in the old text.
        const after = reparse(
            parse(text, "component", OPTIONS),
            [
                { start: at, end: at, text: "abc" },
                { start: at, end: at + 2, text: "" },
            ],
            OPTIONS,
        );
        assert.equal(after.text, text.slice(0, at) + "abc" + text.slice(at + 2));
        assertSameAsFull(after, "component", () => "after the changes");
    });

    it("keeps the order of insertions at the same offset", () => {
        const text = largeScriptComponent();
        const at = text.indexOf("var total", text.indexOf("compute75("));
        const after = reparse(
            parse(text, "component", OPTIONS),
            [
                { start: at, end: at, text: "a = 1; " },
                { start: at, end: at, text: "b = 2; " },
            ],
            OPTIONS,
        );
        assert.equal(after.text, text.slice(0, at) + "a = 1; b = 2; " + text.slice(at));
        assertSameAsFull(after, "component", () => "after the changes");
    });

    it("applies several changes at once", () => {
        const text = largeScriptComponent();
        const before = parse(text, "component", OPTIONS);
        const at = text.indexOf("var total", text.indexOf("compute75("));
        const changes: TextChange[] = [
            { start: at + 4, end: at + 9, text: "sum" },
            { start: at, end: at, text: "// note\n        " },
        ];
        const after = reparse(before, changes, OPTIONS);
        assertSameAsFull(after, "component", () => "after the changes");
    });
});
