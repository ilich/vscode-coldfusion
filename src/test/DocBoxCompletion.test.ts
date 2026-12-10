import * as assert from "assert";
import * as vscode from "vscode";
import { DOCBOX_TAGS, DocBoxCompletionProvider } from "../docbox/DocBoxCompletionProvider";
import { openCfml } from "./helpers";

async function completionsAt(content: string, language?: string): Promise<vscode.CompletionItem[]> {
    const { document, position } = await openCfml(content, language);
    return new DocBoxCompletionProvider().provideCompletionItems(document, position) ?? [];
}

const labels = (items: vscode.CompletionItem[]) =>
    items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));

function snippet(item: vscode.CompletionItem | undefined): string | undefined {
    return item?.insertText instanceof vscode.SnippetString ? item.insertText.value : undefined;
}

suite("DocBox completion", () => {
    test("JavaScript in an HTML <script> block gets no DocBox completion", async () => {
        assert.deepStrictEqual(await completionsAt("<cfset x=1>\n<script>\n/**|\nfunction js(a) {}\n</script>"), []);
    });

    test("a script component with <cf in a string still gets the skeleton", async () => {
        const items = await completionsAt('component {\n    x = "<cfoutput>";\n    /**|\n    function f() {}\n}');
        assert.deepStrictEqual(labels(items), ["/** */"]);
    });

    test("a .cfs script-only template gets the skeleton and argument names", async () => {
        const items = await completionsAt(
            'writeOutput(greet("Ann"));\n/**|\nstring function greet(name) {}',
            "cfscript",
        );
        assert.strictEqual(
            snippet(items[0]),
            "/**\n * ${1:Description}\n *\n * @param name ${2:Description}\n * @return ${3:Description}\n */",
        );
        const params = await completionsAt("/**\n * @param |\n */\nfunction greet(name) {}", "cfscript");
        assert.deepStrictEqual(labels(params), ["name"]);
    });

    test("/** above a script function offers the skeleton, replacing the /**", async () => {
        const items = await completionsAt("/**|\nnumeric function add(a, b) {}");
        assert.deepStrictEqual(labels(items), ["/** */"]);
        assert.strictEqual(
            snippet(items[0]),
            "/**\n * ${1:Description}\n *\n * @param a ${2:Description}\n * @param b ${3:Description}\n * @return ${4:Description}\n */",
        );
        const range = items[0].range as vscode.Range;
        assert.ok(range.start.isEqual(new vscode.Position(0, 0)));
        assert.ok(range.end.isEqual(new vscode.Position(0, 3)));
    });

    test("inside <cfscript> in a tag page, the skeleton keeps the line's indentation", async () => {
        const items = await completionsAt("<cfset x=1>\n<cfscript>\n  /**|\n  function f(a) {}\n</cfscript>");
        assert.strictEqual(
            snippet(items[0]),
            "/**\n   * ${1:Description}\n   *\n   * @param a ${2:Description}\n   * @return ${3:Description}\n   */",
        );
        // The snippet already carries the indentation; VS Code must not add it again.
        assert.strictEqual(items[0].keepWhitespace, true);
    });

    test("/** with no declaration after it offers a description-only comment", async () => {
        const items = await completionsAt("/**|\nx = 1;");
        assert.strictEqual(snippet(items[0]), "/**\n * ${1:Description}\n */");
    });

    test("/** in tag markup offers nothing", async () => {
        assert.deepStrictEqual(await completionsAt("<cfset x=1>\n/**|"), []);
    });

    test("after @ in a doc comment, offers the block tags and the function's arguments", async () => {
        const items = await completionsAt("/**\n * @|\n */\nfunction f(alpha, beta) {}");
        const found = labels(items);
        for (const tag of [...DOCBOX_TAGS, "alpha", "beta"]) {
            assert.ok(found.includes(tag), tag);
        }
    });

    test("after @param, offers only the arguments that aren't documented yet", async () => {
        const items = await completionsAt("/**\n * @param alpha x\n * @param |\n */\nfunction f(alpha, beta) {}");
        assert.deepStrictEqual(labels(items), ["beta"]);
    });

    test("@ outside a doc comment offers nothing", async () => {
        assert.deepStrictEqual(await completionsAt('x = "a@|";'), []);
        assert.deepStrictEqual(await completionsAt("/* plain\n * @|\n */\nfunction f(a) {}"), []);
    });
});
