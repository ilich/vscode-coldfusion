// Conformance with Lucee: our tree, in Lucee's vocabulary (luceeShape.ts), against the trees
// Lucee's own astFromString() gives for the fixtures in resources/test/parser/conformance. The
// goldens (`<fixture>.lucee.json`) are generated with `pnpm run conformance:goldens`; this test
// only reads them, so it needs neither Java nor the network. The differences we keep on purpose
// are in known-differences.json, each with its reason (and in docs/parser/deviations.md).

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { parse, sourceKindFor } from "../index";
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

describe("conformance with Lucee's astFromString", () => {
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
