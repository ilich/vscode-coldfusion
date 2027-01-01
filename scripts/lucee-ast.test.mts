import * as assert from "node:assert/strict";
import { test } from "node:test";
import { differentResults } from "./lucee-ast.mts";

test("differentResults lists the files whose result changed between two runs", () => {
    const first = [
        { file: "a.cfm", ast: { type: "Program", body: [] } },
        { file: "b.cfs", error: "Syntax Error" },
        { file: "c.cfc", ast: { type: "Program", end: 40 } },
    ];
    const second = [
        { file: "c.cfc", ast: { type: "Program", end: 28 } },
        { file: "b.cfs", error: "Syntax Error" },
        { file: "a.cfm", ast: { type: "Program", body: [] } },
    ];
    assert.deepEqual(differentResults(first, second), ["c.cfc"]);
});

test("differentResults counts a file missing from the second run as changed", () => {
    assert.deepEqual(differentResults([{ file: "a.cfm", ast: {} }], []), ["a.cfm"]);
});
