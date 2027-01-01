// Integration tests: the expression, statement and template parsers working together, on small
// inputs that cross from one to another and on whole, realistic files
// (resources/test/parser/files).

import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parse, sourceKindFor, type ParseResult, type SourceKind } from "../index";
import { setParseHookForTesting } from "../internal";
import { LUCEE_TAGS, TEST_TAGS, checkInvariants, dump, fixtures, parseText } from "./helpers";

/** Parses with the real tag table and checks the invariants. */
function parseReal(text: string, kind: SourceKind): ParseResult {
    const result = parse(text, kind, { tags: LUCEE_TAGS });
    checkInvariants(result);
    return result;
}

function errorsOf(result: ParseResult): string[] {
    return result.errors.map(
        (e) => `${e.code} at ${e.start}: ${e.message} ${JSON.stringify(result.text.slice(e.start, e.start + 40))}`,
    );
}

/** The dumps of the root's body; asserts there are no errors. */
function clean(text: string, kind: SourceKind = "template"): string[] {
    const result = parseText(text, kind);
    assert.deepEqual(errorsOf(result), [], `errors in ${JSON.stringify(text)}`);
    return result.root.body.map((node) => dump(node, text));
}

describe("integration: the parsers inside each other", () => {
    it("parses a closure with a body inside a tag attribute expression", () => {
        assert.deepEqual(clean("<cfset f = function(a) { return a; }>"), [
            "(Tag cfset (Assignment ASSIGN (Identifier f) (FunctionExpression (Parameter (Identifier a)) (Block (Return (Identifier a))))))",
        ]);
        assert.deepEqual(clean("<cfset g = (a) => { return a > 1; }>"), [
            "(Tag cfset (Assignment ASSIGN (Identifier g) (ArrowFunction (Parameter (Identifier a)) (Block (Return (Binary GT (Identifier a) (NumberLiteral 1)))))))",
        ]);
    });

    it("parses an inline component with a function", () => {
        assert.deepEqual(clean("x = new component { function f() {} };", "script"), [
            "(ExpressionStatement (Assignment ASSIGN (Identifier x) (New (Identifier component) (ComponentDeclaration component (Block (FunctionDeclaration (Identifier f) (Block)))))))",
        ]);
        assert.deepEqual(clean('x = new component extends="Base" { property name="a"; };', "script"), [
            '(ExpressionStatement (Assignment ASSIGN (Identifier x) (New (Identifier component) (ComponentDeclaration component (Attribute extends (StringLiteral "\\"" (StringText Base))) (Block (ScriptTag property statement (Attribute name (StringLiteral "\\"" (StringText a)))))))))',
        ]);
    });

    it("parses cfscript inside cfoutput, with #x# after it", () => {
        assert.deepEqual(clean("<cfoutput><cfscript>x = 1;</cfscript>#x#</cfoutput>"), [
            "(Tag cfoutput (Tag cfscript (ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1))) (EndTag cfscript)) (Output (Identifier x)) (EndTag cfoutput))",
        ]);
    });

    it("parses a tag island inside a function inside a script component", () => {
        const text =
            "component {\n  function f() {\n    ```<cfif a GT b><cfset y = 1></cfif>```\n    return 1;\n  }\n}";
        assert.deepEqual(clean(text, "component"), [
            "(ComponentDeclaration component (Block (FunctionDeclaration (Identifier f) (Block (TagIsland (Tag cfif (Binary GT (Identifier a) (Identifier b)) (Tag cfset (Assignment ASSIGN (Identifier y) (NumberLiteral 1))) (EndTag cfif))) (Return (NumberLiteral 1))))))",
        ]);
    });

    it("parses `<cfset var x = …>` as a local declaration", () => {
        assert.deepEqual(clean("<cfset var x = 1><cfset VAR y>"), [
            "(Tag cfset declaresVar (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            "(Tag cfset declaresVar (Identifier y))",
        ]);
        // `var` alone, or as a variable, is not a declaration.
        assert.deepEqual(clean("<cfset var = 1><cfset var.x = 2>"), [
            "(Tag cfset (Assignment ASSIGN (Identifier var) (NumberLiteral 1)))",
            "(Tag cfset (Assignment ASSIGN (Member (Identifier var) (Identifier x)) (NumberLiteral 2)))",
        ]);
    });
});

describe("integration: the real tag table", () => {
    it("knows Lucee's hidden core tags, such as admin in script", () => {
        const result = parseReal('admin action="getMappings" type="web" password="p" returnVariable="m";', "script");
        assert.deepEqual(errorsOf(result), []);
        assert.equal(dump(result.root.body[0]).startsWith("(ScriptTag admin statement"), true);
    });
});

describe("integration: the fixture files", () => {
    for (const file of fixtures()) {
        it(`parses ${file.name} (${file.kind}) with no errors`, () => {
            const result = parseReal(file.text, file.kind);
            assert.deepEqual(errorsOf(result), []);
            assert.equal(result.degraded, undefined);
        });
    }

    it("reads the fixtures as the kinds Lucee does", () => {
        const kinds = Object.fromEntries(fixtures().map((f) => [f.name, f.kind]));
        assert.equal(kinds["UserService.cfc"], "template");
        assert.equal(kinds["Order.cfc"], "component");
        assert.equal(kinds["report.cfs"], "script");
        assert.equal(kinds["orders.cfm"], "template");
    });

    for (const name of ["Order.cfc", "orders.cfm", "layout.cfm"]) {
        it(`gives the same tree for ${name} with CRLF line breaks and a BOM`, () => {
            const file = fixtures().find((f) => f.name === name)!;
            const lf = dump(parseReal(file.text, file.kind).root);
            const crlfText = file.text.replace(/\n/g, "\r\n");
            const crlf = parseReal(crlfText, file.kind);
            assert.deepEqual(errorsOf(crlf), []);
            // Only the text of doc comments and multi-line strings differs.
            const lfOnly = (d: string): string => d.replaceAll("\\r\\n", "\\n");
            assert.equal(lfOnly(dump(crlf.root)), lf);
            const bomText = "\uFEFF" + crlfText;
            const bom = parseReal(bomText, sourceKindFor(name, bomText));
            assert.deepEqual(errorsOf(bom), []);
            // A leading BOM is trivia, in templates too (Lucee drops it when it reads the file).
            assert.equal(lfOnly(dump(bom.root)), lf);
            assert.equal(bom.tokens[0].kind, "whitespace");
        });
    }
});

describe("integration: the syntax features of scripts/grammar.test.mts", () => {
    it('parses "modern Lucee syntax"', () => {
        const lines = [
            "static { counter = 0; }",
            "static function make() { return static.counter; }",
            'final component extends="base" {}',
            "abstract function run();",
            "f = (a, b) => a + b;",
            'http url="https://x" result="r" { httpparam name="a" value="b"; }',
            "import java.util.HashMap;",
            "import org.lucee.cfml.*;",
            "m = new java:java.util.HashMap();",
            "v = a ?: b;",
            "n = user?.name;",
            "t = ok ? .5 : 1;",
            "import java:java.io.File;",
            "double = function (a) { return a * 2; };",
            "arr.map(function (x) { return x; });",
        ];
        const body = clean(lines.join("\n"), "script");
        assert.equal(body.length, lines.length);
        assert.match(body[4], /ArrowFunction/);
        assert.match(body[9], /Binary ELVIS/);
        assert.match(body[11], /Conditional/);
    });

    it('parses "modern Lucee syntax in tag expressions"', () => {
        assert.deepEqual(
            clean("<cfset v = a ?: b>\n<cfset n = user?.name>\n<cfset m = new java:java.util.HashMap()>").filter((d) =>
                d.startsWith("(Tag"),
            ).length,
            3,
        );
    });

    it('parses "sub-components"', () => {
        const body = clean('component {}\ncomponent name="Sub" {\n    function hi() {}\n}', "component");
        assert.equal(body.length, 2);
        assert.match(body[1], /FunctionDeclaration \(Identifier hi\)/);
    });

    it('parses ".cfs script-only templates"', () => {
        // The grammar test's last line, `<div class="box">`, is not valid script: Lucee rejects it.
        const text = [
            'writeOutput("Hello from a .cfs file!");',
            "var total = arrayReduce(items, function(a, b) { return a + b; }, 0);",
            'if (x eq 1) { writeOutput("#x#"); }',
            `q = queryExecute("SELECT * FROM t WHERE n = '#x#'");`,
            "/**",
            " * @param name Who to greet",
            " */",
            "function greet(name) { return 'Hi'; }",
        ].join("\n");
        assert.equal(clean(text, "script").length, 5);
    });

    it('parses "numeric struct keys in dot notation"', () => {
        const text = [
            "<cfscript>",
            's.2746 = "Monsterboard";',
            "x = 1.5 + s.27;",
            "</cfscript>",
            '<cfset s.2746 = "x">',
            "<cfoutput>#s.2746#</cfoutput>",
            "<p>after</p>",
        ].join("\n");
        const body = clean(text).join(" ");
        assert.match(body, /\(Member \(Identifier s\) \(Identifier 2746\)\)/);
        assert.match(body, /\(Binary PLUS \(NumberLiteral 1\.5\) \(Member \(Identifier s\) \(Identifier 27\)\)\)/);
        assert.match(body, /\(Output \(Member \(Identifier s\) \(Identifier 2746\)\)\)/);
    });
});

/** The error codes of a parse with the test tags. */
function codesOf(text: string, kind: SourceKind = "template"): string[] {
    return parseText(text, kind).errors.map((e) => e.code);
}

describe("integration: script statements with the real expression parser", () => {
    it("parses members, calls, new, ++, ::, static and literals in statements", () => {
        assert.deepEqual(
            clean("a.b.c(1).d[2] = new x.Y(z: 1); v = A::m + static.x++; arr = [1, {k: [2]}];", "script"),
            [
                "(ExpressionStatement (Assignment ASSIGN (Index (Member (Call (Member (Member (Identifier a) (Identifier b)) (Identifier c)) (Argument (NumberLiteral 1))) (Identifier d)) (NumberLiteral 2)) (New (Member (Identifier x) (Identifier Y)) (Argument z : (NumberLiteral 1)))))",
                "(ExpressionStatement (Assignment ASSIGN (Identifier v) (Binary PLUS (StaticAccess (Identifier A) (Identifier m)) (Update ++ (Member (Identifier static) (Identifier x))))))",
                "(ExpressionStatement (Assignment ASSIGN (Identifier arr) (ArrayLiteral (NumberLiteral 1) (StructLiteral (StructProperty : (Identifier k) (ArrayLiteral (NumberLiteral 2)))))))",
            ],
        );
    });

    it("continues a statement across a line break when a name is followed by (", () => {
        assert.deepEqual(clean("g = h\n(1)", "script"), [
            "(ExpressionStatement (Assignment ASSIGN (Identifier g) (Call (Identifier h) (Argument (NumberLiteral 1)))))",
        ]);
    });

    it("parses for headers", () => {
        assert.deepEqual(
            clean("for (i = 1; i <= n; i++) {} for (k in getKeys()) {} for (var j = 1; j < 3; j++) x = j;", "script"),
            [
                "(For (Assignment ASSIGN (Identifier i) (NumberLiteral 1)) (Binary LTE (Identifier i) (Identifier n)) (Update ++ (Identifier i)) (Block))",
                "(ForIn (Identifier k) (Call (Identifier getKeys)) (Block))",
                "(For (VarStatement (Identifier j) (NumberLiteral 1)) (Binary LT (Identifier j) (NumberLiteral 3)) (Update ++ (Identifier j)) (ExpressionStatement (Assignment ASSIGN (Identifier x) (Identifier j))))",
            ],
        );
    });

    it("parses `case x:` with no space and `case a & b:`", () => {
        assert.deepEqual(clean("switch (x) { case someVar: y = 1; break; case a & b: y = f():g; }", "script"), [
            "(Switch (Identifier x) (SwitchCase (Identifier someVar) (ExpressionStatement (Assignment ASSIGN (Identifier y) (NumberLiteral 1))) (Break)) (SwitchCase (Binary CONCAT (Identifier a) (Identifier b)) (ExpressionStatement (Assignment ASSIGN (Identifier y) (Call (Identifier f) (Identifier g))))))",
        ]);
    });

    it("parses tags in script with expression values", () => {
        assert.deepEqual(
            clean(
                'throw { message: "m" }; lock name="l" timeout=1 { application.x++; } query name="q" cachedwithin=createTimespan(0, 1, 0, 0) { echo("x"); }',
                "script",
            ),
            [
                '(ScriptTag throw statement (Attribute message implicit (StructLiteral (StructProperty : (Identifier message) (StringLiteral "\\"" (StringText m))))))',
                '(ScriptTag lock statement (Attribute name (StringLiteral "\\"" (StringText l))) (Attribute timeout (NumberLiteral 1)) (Block (ExpressionStatement (Update ++ (Member (Identifier application) (Identifier x))))))',
                '(ScriptTag query statement (Attribute name (StringLiteral "\\"" (StringText q))) (Attribute cachedwithin (Call (Identifier createTimespan) (Argument (NumberLiteral 0)) (Argument (NumberLiteral 1)) (Argument (NumberLiteral 0)) (Argument (NumberLiteral 0)))) (Block (ExpressionStatement (Call (Identifier echo) (Argument (StringLiteral "\\"" (StringText x)))))))',
            ],
        );
    });

    it("reads tag names used as variables as expressions, with no errors", () => {
        assert.deepEqual(clean("import += 1; lock += 1; abort -1;", "script"), [
            "(ExpressionStatement (Assignment PLUS_ASSIGN (Identifier import) (NumberLiteral 1)))",
            "(ExpressionStatement (Assignment PLUS_ASSIGN (Identifier lock) (NumberLiteral 1)))",
            "(ExpressionStatement (Binary MINUS (Identifier abort) (NumberLiteral 1)))",
        ]);
    });

    it("parses an arrow function's block body as a function body", () => {
        // A doc comment inside isn't attached to a declaration, as in a closure.
        assert.deepEqual(clean("f = () => { /** d */ function g() {} };", "script"), [
            "(ExpressionStatement (Assignment ASSIGN (Identifier f) (ArrowFunction (Block (FunctionDeclaration (Identifier g) (Block))))))",
        ]);
    });
});

describe("integration: tags with the real expression and script parsers", () => {
    it("parses <cfif a GT b> and <cfwhile i LT 10> with no errors", () => {
        assert.deepEqual(clean("<cfif a GT b>x</cfif><cfwhile i LT 10>y</cfwhile>"), [
            '(Tag cfif (Binary GT (Identifier a) (Identifier b)) (Text "x") (EndTag cfif))',
            '(Tag cfwhile (Binary LT (Identifier i) (NumberLiteral 10)) (Text "y") (EndTag cfwhile))',
        ]);
    });

    it("parses cfscript bodies, where </cfscript> in a string or comment doesn't end them", () => {
        assert.deepEqual(clean('<cfscript>x = "</cfscript>"; /* </cfscript> */ // </cfscript>\ny = 2;</cfscript>'), [
            '(Tag cfscript (ExpressionStatement (Assignment ASSIGN (Identifier x) (StringLiteral "\\"" (StringText </cfscript>)))) (ExpressionStatement (Assignment ASSIGN (Identifier y) (NumberLiteral 2))) (EndTag cfscript))',
        ]);
    });

    it("stops #…# at > in text with one error, and still closes cfoutput", () => {
        const result = parseText("<cfoutput>#a > b#</cfoutput>");
        assert.deepEqual(
            result.errors.map((e) => [e.code, e.start]),
            [["expected", 12]],
        );
        assert.match(dump(result.root), /\(EndTag cfoutput\)\)\)$/);
    });

    it("parses the expression forms of templates", () => {
        assert.deepEqual(
            clean(
                '<cfif a < b>x</cfif><cfset x = 1 / 2 /><cfset y = 1/ ><cfoutput>#x = 5# #"#fn("a")#"#</cfoutput><cfreturn "hi " & arguments.who>',
            ),
            [
                '(Tag cfif (Binary LT (Identifier a) (Identifier b)) (Text "x") (EndTag cfif))',
                "(Tag cfset selfClosing (Assignment ASSIGN (Identifier x) (Binary DIVIDE (NumberLiteral 1) (NumberLiteral 2))))",
                "(Tag cfset selfClosing (Assignment ASSIGN (Identifier y) (NumberLiteral 1)))",
                '(Tag cfoutput (Output (Assignment ASSIGN (Identifier x) (NumberLiteral 5))) (Text " ") (Output (StringLiteral "\\"" (Interpolation (Call (Identifier fn) (Argument (StringLiteral "\\"" (StringText a))))))) (EndTag cfoutput))',
                '(Tag cfreturn (Binary CONCAT (StringLiteral "\\"" (StringText "hi ")) (Member (Identifier arguments) (Identifier who))))',
            ],
        );
    });

    it("lets a // comment in a tag expression swallow the >, as Lucee (01 §4.1)", () => {
        assert.deepEqual(codesOf("<cfset x = a // note>\n<cfset y = 1>"), ["unexpected"]);
    });

    it("gives one error for the two half-typed island ends", () => {
        assert.deepEqual(codesOf("```<cfif a GT ```", "script"), ["expected"]);
        // The start tag isn't closed (at its name) and `&` is unexpected: one line, so the first shows.
        assert.deepEqual(codesOf("```<cfhttp & ```", "script"), ["unclosed"]);
    });

    it("keeps backticks inside a tag's string in an island, as Lucee; six stay literal", () => {
        assert.deepEqual(clean('x = 1; ```<cfset y = "a```b"><cfoutput>c``````d</cfoutput>``` z = 2;', "script"), [
            "(ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            '(TagIsland (Tag cfset (Assignment ASSIGN (Identifier y) (StringLiteral "\\"" (StringText a```b)))) (Tag cfoutput (Text "c``````d") (EndTag cfoutput)))',
            "(ExpressionStatement (Assignment ASSIGN (Identifier z) (NumberLiteral 2)))",
        ]);
    });
});

describe("integration: quote recovery", () => {
    it("reads a multi-line value followed directly by the next attribute, as Lucee", () => {
        assert.equal(clean('<cfparam name="x\ny"default="z">').length, 1);
        assert.equal(clean('param name="x\ny"default="z";', "script").length, 1);
    });

    it("keeps a string to its line when a quote is missing", () => {
        const script = parseText('x = "abc;\ny = "def";\nz = 1;', "script");
        assert.deepEqual(
            script.errors.map((e) => [e.code, e.start]),
            [["unclosed", 4]],
        );
        assert.equal(script.root.body.length, 3);
        const tag = parseText(
            '<cfproperty name="cache" type="struct>\n\n<cffunction name="init"><cfreturn 1></cffunction>',
        );
        assert.deepEqual(
            tag.errors.map((e) => e.code),
            ["unclosed"],
        );
        assert.match(dump(tag.root), /\(Tag cffunction .*\(EndTag cffunction\)\)\)$/);
    });
});

describe("integration: the parse as a whole", () => {
    it("reports degraded through parse() when the budget is spent inside a tag island", () => {
        let seed = 1;
        let soup = "";
        for (let i = 0; i < 200_000; i++) {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            soup += "'#\"(a "[seed % 6];
        }
        const result = parseText(`x = 1;\n\`\`\`<cfscript>x = ${soup}</cfscript>\`\`\`\ny = 2;`, "script");
        assert.equal(result.degraded, true);
        assert.equal(parseText("x = 1;\n```<cfscript>x = 2;</cfscript>```", "script").degraded, undefined);
    });

    it("falls back to one error node when a sub-parser throws, and checkInvariants catches it", () => {
        setParseHookForTesting(() => {
            throw new Error("boom");
        });
        try {
            const text = "<cfset x = 1>\r\nhello";
            const result = parse(text, "template", { tags: TEST_TAGS });
            assert.equal(result.crashed, "boom");
            assert.deepEqual(result.tokens, [{ kind: "error", start: 0, end: text.length }]);
            assert.equal(dump(result.root, text), `(TemplateFile (ErrorNode ${JSON.stringify(text)}))`);
            assert.deepEqual(
                result.errors.map((e) => [e.start, e.end]),
                [[0, 13]],
                "the error covers the first line",
            );
            assert.equal(result.degraded, true);
            assert.throws(() => checkInvariants(result), /the parser threw: boom/);
            assert.equal(parse("", "script", { tags: TEST_TAGS }).tokens.length, 0);
        } finally {
            setParseHookForTesting(undefined);
        }
        assert.equal(parse("x = 1;", "script", { tags: TEST_TAGS }).crashed, undefined);
    });
});
