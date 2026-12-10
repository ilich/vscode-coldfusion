import * as assert from "assert";
import { declarationAfter, declarationAt } from "../docbox/declarations";
import { docCommentSnippet, missingDocLines } from "../docbox/docComment";

const fn = (source: string) => {
    const decl = declarationAfter(source, 0);
    assert.ok(decl, source);
    return decl;
};

suite("DocBox doc comment", () => {
    test("a function gets a description, one @param per argument and @return", () => {
        assert.strictEqual(
            docCommentSnippet(fn("numeric function add(a, b) {}"), ""),
            [
                "/**",
                " * ${1:Description}",
                " *",
                " * @param a ${2:Description}",
                " * @param b ${3:Description}",
                " * @return ${4:Description}",
                " */",
            ].join("\n"),
        );
    });

    test("every line after the first is indented", () => {
        const lines = docCommentSnippet(fn("function f(a) {}"), "    ").split("\n");
        assert.strictEqual(lines[0], "/**");
        for (const line of lines.slice(1)) {
            assert.ok(line.startsWith("     *"), JSON.stringify(line));
        }
    });

    test("void functions get no @return; functions without a return type do", () => {
        assert.doesNotMatch(docCommentSnippet(fn("void function f() {}"), ""), /@return/);
        assert.doesNotMatch(docCommentSnippet(fn("VOID function f() {}"), ""), /@return/);
        assert.match(docCommentSnippet(fn("function f() {}"), ""), /@return \$\{2:Description\}/);
    });

    test("a function with a hint attribute gets no description line", () => {
        assert.strictEqual(
            docCommentSnippet(fn('void function f(a) hint="Does it" {}'), ""),
            "/**\n * @param a ${1:Description}\n */",
        );
    });

    test("components, interfaces, properties and unknown declarations get a description only", () => {
        const descriptionOnly = "/**\n * ${1:Description}\n */";
        assert.strictEqual(docCommentSnippet(fn("component {}"), ""), descriptionOnly);
        assert.strictEqual(docCommentSnippet(fn("interface {}"), ""), descriptionOnly);
        assert.strictEqual(docCommentSnippet(fn('property name="x";'), ""), descriptionOnly);
        assert.strictEqual(docCommentSnippet(undefined, ""), descriptionOnly);
    });

    test("escapes $ in argument names", () => {
        assert.match(docCommentSnippet(fn("void function f($scope) {}"), ""), /@param \\\$scope \$\{2:Description\}/);
    });

    test("missingDocLines lists undocumented arguments and a missing @return", () => {
        const source = "/**\n * Adds\n * @param a first\n * @B second\n */\nnumeric function add(a, b, c) {}";
        const decl = declarationAt(source, source.indexOf("add"), true);
        assert.ok(decl);
        assert.deepStrictEqual(missingDocLines(decl), ["@param c ${1:Description}", "@return ${2:Description}"]);
    });

    test("missingDocLines accepts @returns and returns nothing when everything is documented", () => {
        const source = "/**\n * Adds\n * @a first\n * @returns the sum\n */\nnumeric function add(a) {}";
        const decl = declarationAt(source, source.indexOf("add"), true);
        assert.ok(decl);
        assert.deepStrictEqual(missingDocLines(decl), []);
    });
});
