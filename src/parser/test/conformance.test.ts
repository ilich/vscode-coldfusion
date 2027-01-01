// Conformance with Lucee: our tree, in Lucee's vocabulary (luceeShape.ts), against the trees
// Lucee's own astFromString() gives for the fixtures in resources/test/parser/conformance. The
// goldens (`<fixture>.lucee.json`) are generated with `pnpm run conformance:goldens`; this test
// only reads them, so it needs neither Java nor the network. The differences we keep on purpose
// are in known-differences.json, each with its reason (and in docs/parser/deviations.md).

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { parse, sourceKindFor, walk, type ParseResult } from "../index";
import { LUCEE_TAGS, checkInvariants } from "./helpers";
import { differences, normalise, toLuceeShape, type NormaliseOptions } from "./luceeShape";

const DIR = path.join(__dirname, "..", "..", "..", "resources", "test", "parser", "conformance");

interface KnownDifference {
    file: string;
    /** The location in the normalised tree, e.g. `body[0].right`; everything under it is skipped. */
    path: string;
    reason: string;
}

interface Golden {
    ast?: unknown;
    error?: string;
}

const known = JSON.parse(fs.readFileSync(path.join(DIR, "known-differences.json"), "utf8")) as KnownDifference[];

function skipped(file: string): Set<string> {
    return new Set(known.filter((k) => k.file === file).map((k) => k.path));
}

const fixtures = fs
    .readdirSync(DIR)
    .filter((name) => /\.(cfm|cfc|cfs)$/.test(name))
    .sort();

function compare(name: string, options: NormaliseOptions): void {
    const text = fs.readFileSync(path.join(DIR, name), "utf8");
    const golden = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.lucee.json`), "utf8")) as Golden;
    const result = parse(text, sourceKindFor(name, text), { tags: LUCEE_TAGS });
    checkInvariants(result);
    if (golden.error !== undefined) {
        assert.ok(result.errors.length > 0, `Lucee reports "${golden.error}", the parser reports nothing`);
        return;
    }
    assert.deepEqual(
        result.errors.map((e) => `${e.code} at ${e.start}: ${e.message}`),
        [],
        "Lucee parses this without an error",
    );
    const found = differences(
        normalise(toLuceeShape(result), options),
        normalise(golden.ast, options),
        text,
        skipped(name),
    );
    assert.deepEqual(found, [], `${found.length} difference(s) from Lucee`);
}

/** The differences of a fixture, after `mutate` has changed our tree. */
function mutated(name: string, mutate: (result: ParseResult) => void): number {
    const text = fs.readFileSync(path.join(DIR, name), "utf8");
    const golden = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.lucee.json`), "utf8")) as Golden;
    const result = parse(text, sourceKindFor(name, text), { tags: LUCEE_TAGS });
    mutate(result);
    const options: NormaliseOptions = { positions: "none" };
    return differences(normalise(toLuceeShape(result), options), normalise(golden.ast, options), text).length;
}

describe("conformance with Lucee's astFromString", () => {
    it("notices a wrong tree: the comparison is not blind to what it is meant to check", () => {
        // Function attributes (`output=false cache:true`) are compared.
        assert.ok(
            mutated("function-attributes.cfc", (result) =>
                walk(result.root, (node) => {
                    if (node.kind === "FunctionDeclaration") {
                        node.attributes = [];
                    }
                }),
            ) > 0,
        );
        // The expression of a `cfreturn` is compared as written: a string is not the number 1.
        assert.ok(
            mutated("tag-component.cfc", (result) =>
                walk(result.root, (node) => {
                    if (node.kind === "Tag" && node.name === "cfreturn" && node.expression !== undefined) {
                        const { start, end } = node.expression;
                        node.expression = {
                            kind: "StringLiteral",
                            start,
                            end,
                            quote: '"',
                            parts: [{ kind: "StringText", start, end, value: "1" }],
                        };
                    }
                }),
            ) > 0,
        );
    });

    it("has the goldens of the pinned Lucee version", () => {
        assert.equal(fs.readFileSync(path.join(DIR, "LUCEE_VERSION"), "utf8").trim(), "7.1.2.195");
        for (const name of fixtures) {
            assert.ok(fs.existsSync(path.join(DIR, `${name}.lucee.json`)), `${name} has no golden`);
        }
    });

    it("gives a reason for every known difference, on a fixture that exists", () => {
        for (const entry of known) {
            assert.ok(entry.reason.trim().length > 0, `${entry.file} ${entry.path} has no reason`);
            assert.ok(fixtures.includes(entry.file), `${entry.file} is not a fixture`);
        }
    });

    describe("tree shapes, without positions", () => {
        for (const name of fixtures) {
            it(name, () => compare(name, { positions: "none" }));
        }
    });

    describe("tree shapes, with offsets", () => {
        for (const name of fixtures) {
            it(name, () => compare(name, { positions: "offsets" }));
        }
    });
});
