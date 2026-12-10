import * as assert from "assert";
import { declarationAfter, declarationAt, isDocBoxScript } from "../docbox/declarations";

/** Removes the `|` cursor marker and returns the text and the marker's offset. */
function at(source: string): [string, number] {
    const offset = source.indexOf("|");
    assert.ok(offset !== -1, "missing | marker");
    return [source.slice(0, offset) + source.slice(offset + 1), offset];
}

const after = (source: string) => declarationAfter(...at(source));
const scriptAt = (source: string) => declarationAt(...at(source), true);
const tagAt = (source: string) => declarationAt(...at(source), false);

suite("DocBox declarations", () => {
    test("reads a script function's return type and arguments", () => {
        const decl = after("|\npublic numeric function add(required numeric a, b = 1) {}");
        assert.ok(decl);
        assert.strictEqual(decl.syntax, "script");
        assert.strictEqual(decl.kind, "function");
        assert.strictEqual(decl.name, "add");
        assert.strictEqual(decl.returnType, "numeric");
        assert.deepStrictEqual(
            decl.arguments.map((a) => ({ name: a.name, type: a.type, required: a.required })),
            [
                { name: "a", type: "numeric", required: true },
                { name: "b", type: undefined, required: false },
            ],
        );
    });

    test("reads multi-line arguments whose defaults contain commas, parentheses and strings", () => {
        const decl = after(
            '|\nfunction f(\n  string sep = ",",\n  struct opts = {a: 1, b: fn(2, 3)},\n  required any x\n) {}',
        );
        assert.deepStrictEqual(
            decl?.arguments.map((a) => a.name),
            ["sep", "opts", "x"],
        );
    });

    test("a hint attribute counts as the description; modifiers aren't return types", () => {
        const decl = after('|\nprivate function g() hint="Says hi" {}');
        assert.strictEqual(decl?.hasHint, true);
        assert.strictEqual(decl?.returnType, undefined);
    });

    test("reads a void return type", () => {
        assert.strictEqual(after("|\nvoid function h() {}")?.returnType, "void");
    });

    test("is case-insensitive", () => {
        const decl = after("|\nPUBLIC STRING FUNCTION Shout(REQUIRED STRING s) {}");
        assert.strictEqual(decl?.name, "Shout");
        assert.strictEqual(decl?.arguments[0].required, true);
    });

    test("recognizes components, interfaces and properties", () => {
        assert.strictEqual(after('|\ncomponent extends="base" {}')?.kind, "component");
        assert.strictEqual(after("|\ninterface {}")?.kind, "interface");
        assert.strictEqual(after('|\nproperty name="id" type="numeric";')?.kind, "property");
    });

    test("returns undefined when the next code isn't a declaration", () => {
        assert.strictEqual(after("|\nx = 1;\nfunction late() {}"), undefined);
    });

    test("skips comments before the declaration", () => {
        assert.strictEqual(after("|\n// note\n/* more */\nfunction f() {}")?.name, "f");
    });

    test("finds the doc comment directly above a function", () => {
        const comment = "/**\n * Old\n */";
        const decl = scriptAt(comment + "\nfunction f(a) {|}");
        assert.strictEqual(decl?.docComment?.text, comment);
        assert.strictEqual(decl?.docComment?.start, 0);
    });

    test("a plain /* */ comment above isn't a doc comment", () => {
        assert.strictEqual(scriptAt("/* not docs */\nfunction f(a) {|}")?.docComment, undefined);
    });

    test("uses the function that contains the cursor, ignoring 'function' and braces in strings", () => {
        const decl = scriptAt('function outer(a) {\n  var s = "function fake() {";\n  | \n}\nfunction next() {}');
        assert.strictEqual(decl?.name, "outer");
    });

    test("uses the innermost containing function", () => {
        const decl = scriptAt(
            "component {\n  function outer() {\n    var f = function inner(x) { return |x; };\n  }\n}",
        );
        assert.strictEqual(decl?.name, "inner");
    });

    test("outside a function, uses the next declaration and skips commented-out ones", () => {
        assert.strictEqual(scriptAt("// function commented() {}\n|\nfunction real() {}")?.name, "real");
    });

    test("outside a function, a declaration on the cursor's line counts", () => {
        assert.strictEqual(scriptAt("x = 1;\nfunction here() {}|\nfunction later() {}")?.name, "here");
    });

    test("returns undefined when there is nothing to document", () => {
        assert.strictEqual(scriptAt("x = 1;|\ny = 2;"), undefined);
    });

    test("reads a tag function and its arguments", () => {
        const [text, offset] = at(
            '<cffunction name="save" returntype="void" hint="Saves">\n' +
                '  <cfargument name="id" required="true" type="numeric">\n' +
                '  <cfargument name="note" hint="x">\n' +
                "  |\n" +
                "</cffunction>",
        );
        const decl = declarationAt(text, offset, false);
        assert.ok(decl);
        assert.strictEqual(decl.syntax, "tag");
        assert.strictEqual(decl.kind, "function");
        assert.strictEqual(decl.name, "save");
        assert.strictEqual(decl.returnType, "void");
        assert.strictEqual(decl.hasHint, true);
        assert.strictEqual(decl.hintOffset, undefined);
        assert.deepStrictEqual(
            decl.arguments.map((a) => [a.name, a.type, a.required, a.hasHint]),
            [
                ["id", "numeric", true, false],
                ["note", undefined, false, true],
            ],
        );
        const idTag = '<cfargument name="id" required="true" type="numeric">';
        assert.strictEqual(decl.arguments[0].hintOffset, text.indexOf(idTag) + idTag.length - 1);
        assert.strictEqual(decl.arguments[1].hintOffset, undefined);
    });

    test("puts the hint after the last attribute: before > and before the space of />", () => {
        const component = tagAt('<cfcomponent displayname="A">|');
        assert.strictEqual(component?.kind, "component");
        assert.strictEqual(component?.hintOffset, '<cfcomponent displayname="A"'.length);

        const [text, offset] = at('|<cfproperty name="x" />');
        const property = declarationAt(text, offset, false);
        assert.strictEqual(property?.kind, "property");
        assert.strictEqual(property?.hintOffset, text.indexOf(" />"));
    });

    test("a > inside an attribute value doesn't end the tag", () => {
        const [text, offset] = at('|<cffunction name="cmp" hint="a > b">\n</cffunction>');
        const decl = declarationAt(text, offset, false);
        assert.strictEqual(decl?.name, "cmp");
        assert.strictEqual(decl?.hasHint, true);
    });

    test("reads tags case-insensitively", () => {
        assert.strictEqual(tagAt('<CFFUNCTION NAME="up">\n|\n</CFFUNCTION>')?.name, "up");
    });

    test("an apostrophe in a page's HTML or CFML comment doesn't hide <cfscript> functions", () => {
        const page =
            "<p>Don't forget</p>\n<!--- it's here --->\n<cfscript>\nfunction foo(a, b) {\n    return |a;\n}\n</cfscript>";
        assert.deepStrictEqual(
            scriptAt(page)?.arguments.map((a) => a.name),
            ["a", "b"],
        );
        const before = "<p>Don't</p>\n<cfscript>\n|\nfunction bar(x) {}\n</cfscript>";
        assert.strictEqual(after(before)?.name, "bar");
    });

    test("text after </cfscript> isn't read as script", () => {
        const page = "<cfscript>\nfunction a() {}\n</cfscript>\n<p>|function fake(y) {}</p>";
        assert.strictEqual(scriptAt(page), undefined);
    });

    test("script argument metadata after the name isn't read as the name", () => {
        const decl = after('|\nfunction f(required string event restargsource="path", string b = "x") {}');
        assert.deepStrictEqual(
            decl?.arguments.map((a) => [a.type, a.name]),
            [
                ["string", "event"],
                ["string", "b"],
            ],
        );
    });

    test("a tag attribute with quotes inside #...# keeps its argument", () => {
        const decl = tagAt('<cffunction name="f">\n<cfargument name="a" default="#foo("x")#">\n|</cffunction>');
        assert.deepStrictEqual(
            decl?.arguments.map((a) => a.name),
            ["a"],
        );
    });

    test("a doc comment containing /* is still the function's comment", () => {
        const decl = scriptAt("/**\n * Reads src/*.cfc\n * @a x\n */\nfunction f(a) {|}");
        assert.strictEqual(decl?.docComment?.start, 0);
    });

    test("variables named component or property aren't declarations", () => {
        assert.strictEqual(scriptAt("|\ncomponent = getIt();\nproperty = 1;\nfunction g(b) {}")?.name, "g");
    });

    test("isDocBoxScript: script components, <cfscript> blocks, but not markup or <script>", () => {
        const check = (source: string) => isDocBoxScript(...at(source));
        assert.strictEqual(check('component {\n    x = "<cfoutput>";\n    |function f() {}\n}'), true);
        assert.strictEqual(check("// uses <cfquery>\ncomponent {\n|\n}"), true);
        assert.strictEqual(check("<p>Don't</p>\n<cfscript>\n|\n</cfscript>"), true);
        assert.strictEqual(check("<cfset x = 1>\n<script>\n|function js() {}\n</script>"), false);
        assert.strictEqual(check('<cffunction name="f">\n|\n</cffunction>'), false);
        assert.strictEqual(check("<cfscript>\nx = 1;\n</cfscript>\n<p>|</p>"), false);
    });

    test("tag markup with nothing to document returns undefined", () => {
        assert.strictEqual(tagAt("<div>|</div>"), undefined);
    });
});
