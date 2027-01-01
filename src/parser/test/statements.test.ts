// Tests of the script statement parser (docs/parser/lucee-behaviour/02-script-statements.md).
//
// Expressions here are identifiers, literals and `a = 1`, so the dumps stay valid when the real
// expression parser replaces the interim stub. Where a statement needs a richer expression, the
// tests check the statement's structure, not the expression's.

import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type ParseResult, type Statement } from "../index";
import { ParserContext, parseScript } from "../internal";
import { TEST_TAGS, dump, parseText } from "./helpers";

function run(text: string): ParseResult {
    return parseText(text, "script");
}

/** The dumps of the top-level statements; asserts there are no errors. */
function d(text: string): string[] {
    const result = run(text);
    assert.deepEqual(result.errors, [], `errors in ${JSON.stringify(text)}`);
    return (result.root.body as Statement[]).map((node) => dump(node, text));
}

/** The dump of the only top-level statement; asserts there are no errors. */
function d1(text: string): string {
    const all = d(text);
    assert.equal(all.length, 1, `one statement in ${JSON.stringify(text)}: ${all.join(" ")}`);
    return all[0];
}

const Q = "(StringLiteral '";
function s(value: string): string {
    return `${Q} (StringText ${value}))`;
}

describe("statements: expression statements and terminators", () => {
    it("ends a statement at a semicolon or a line break", () => {
        assert.deepEqual(d("x = 1\ny = 2"), [
            "(ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            "(ExpressionStatement (Assignment ASSIGN (Identifier y) (NumberLiteral 2)))",
        ]);
        assert.deepEqual(d("x = 1; y = 2;"), [
            "(ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            "(ExpressionStatement (Assignment ASSIGN (Identifier y) (NumberLiteral 2)))",
        ]);
        assert.equal(d("x = 1\r\ny = 2").length, 2, "CRLF is one line break");
    });

    it("counts a // comment's line break but not a line break inside /* */", () => {
        assert.equal(d("x = 1 // note\ny = 2").length, 2);
        const result = run("x = 1 /* a\nb */ y = 2");
        assert.equal(result.errors.length, 1);
        assert.equal(result.errors[0].code, "expected");
        assert.equal(result.errors[0].start, 5);
        assert.equal(result.root.body.length, 2);
    });

    it("reports a missing terminator between two statements on one line", () => {
        const result = run("e = 5 f = 6");
        assert.equal(result.errors.length, 1);
        assert.equal(result.root.body.length, 2);
    });

    it("drops empty statements and includes the semicolon in the range", () => {
        const result = run(";; x = 1 ;");
        assert.equal(result.root.body.length, 1);
        assert.deepEqual([result.root.body[0].start, result.root.body[0].end], [3, 10]);
    });

    it("reads var declarations", () => {
        assert.equal(d1("var x = 1;"), "(VarStatement (Identifier x) (NumberLiteral 1))");
        assert.equal(d1("var y;"), "(VarStatement (Identifier y))");
        assert.equal(d1("VAR z = 'a'"), `(VarStatement (Identifier z) ${s("a")})`);
        assert.equal(d1("var = 1;"), "(ExpressionStatement (Assignment ASSIGN (Identifier var) (NumberLiteral 1)))");
    });

    it("reads a bare identifier as a statement", () => {
        assert.equal(d1("foo;"), "(ExpressionStatement (Identifier foo))");
        assert.equal(d1("else;"), "(ExpressionStatement (Identifier else))");
    });
});

describe("statements: if", () => {
    it("reads if, else if, elseif and else", () => {
        assert.equal(
            d1("if (a) b = 1; else if (c) d = 2; elseif (e) {} else f = 3;"),
            "(If (Identifier a) (ExpressionStatement (Assignment ASSIGN (Identifier b) (NumberLiteral 1))) " +
                "(If (Identifier c) (ExpressionStatement (Assignment ASSIGN (Identifier d) (NumberLiteral 2))) " +
                "(If (Identifier e) (Block) " +
                "(ExpressionStatement (Assignment ASSIGN (Identifier f) (NumberLiteral 3))))))",
        );
    });

    it("binds a dangling else to the innermost if", () => {
        assert.equal(d1("if (a) if (b) {} else {}"), "(If (Identifier a) (If (Identifier b) (Block) (Block)))");
    });

    it("reads mixed-case keywords", () => {
        assert.equal(d1("IF (a) {} ELSE {}"), "(If (Identifier a) (Block) (Block))");
        assert.equal(d1("If (a) {} Else If (b) {}"), "(If (Identifier a) (Block) (If (Identifier b) (Block)))");
    });

    it("reads else; as else with an empty statement", () => {
        assert.equal(
            d1("if (a) x = 1; else;"),
            "(If (Identifier a) (ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1))) (EmptyStatement))",
        );
    });

    it("keeps if as a name when no ( follows", () => {
        assert.equal(d1("if = 1;"), "(ExpressionStatement (Assignment ASSIGN (Identifier if) (NumberLiteral 1)))");
        assert.deepEqual(d("if (a) {}\nelsewhere = 1;"), [
            "(If (Identifier a) (Block))",
            "(ExpressionStatement (Assignment ASSIGN (Identifier elsewhere) (NumberLiteral 1)))",
        ]);
    });

    it("ends the if at its last branch", () => {
        const result = run("if (a) {} else {}  ");
        assert.deepEqual([result.root.body[0].start, result.root.body[0].end], [0, 17]);
    });
});

describe("statements: loops", () => {
    it("reads while and do-while", () => {
        assert.equal(
            d1("while (a) { b = 1; }"),
            "(While (Identifier a) (Block (ExpressionStatement (Assignment ASSIGN (Identifier b) (NumberLiteral 1)))))",
        );
        assert.equal(
            d1("do { b = 1; } while (a);"),
            "(DoWhile (Block (ExpressionStatement (Assignment ASSIGN (Identifier b) (NumberLiteral 1)))) (Identifier a))",
        );
        assert.equal(
            d1("DO x = 1; WHILE (a)"),
            "(DoWhile (ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1))) (Identifier a))",
        );
    });

    it("reads labelled loops, break and continue", () => {
        assert.equal(d1("outer: while (a) { break outer; }"), "(While outer (Identifier a) (Block (Break outer)))");
        assert.equal(
            d1("lbl : /* c */ for (k in s) { continue lbl; }"),
            "(ForIn lbl (Identifier k) (Identifier s) (Block (Continue lbl)))",
        );
        assert.equal(d1("a.b: do {} while (x)"), "(DoWhile a.b (Block) (Identifier x))");
        assert.deepEqual(d("while (a) { break; continue; }"), ["(While (Identifier a) (Block (Break) (Continue)))"]);
    });

    it("takes a break label only from the same line", () => {
        assert.deepEqual(d("while (a) { break\nx = 1 }"), [
            "(While (Identifier a) (Block (Break) (ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))))",
        ]);
    });

    it("reads classic for loops", () => {
        assert.equal(
            d1("for (i = 1; a; i = 2) {}"),
            "(For (Assignment ASSIGN (Identifier i) (NumberLiteral 1)) (Identifier a) (Assignment ASSIGN (Identifier i) (NumberLiteral 2)) (Block))",
        );
        assert.equal(
            d1("for (var i = 1; a; b) {}"),
            "(For (VarStatement (Identifier i) (NumberLiteral 1)) (Identifier a) (Identifier b) (Block))",
        );
        assert.equal(d1("for (;;) {}"), "(For (Block))");
        assert.equal(
            d1("FOR ( ; a ; ) x = 1;"),
            "(For (Identifier a) (ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1))))",
        );
    });

    it("reads for-in with and without var", () => {
        assert.equal(d1("for (k in s) {}"), "(ForIn (Identifier k) (Identifier s) (Block))");
        assert.equal(
            d1("for (var k in s) x = k;"),
            "(ForIn declaresVar (Identifier k) (Identifier s) (ExpressionStatement (Assignment ASSIGN (Identifier x) (Identifier k))))",
        );
    });

    it("reports a comma in a for header, as Lucee does, with one error", () => {
        const result = run("for (i = 0, j = 0; a; b) {}");
        assert.equal(result.errors.length, 1);
        assert.equal(result.root.body.length, 1);
        assert.equal(result.root.body[0].kind, "For");
    });
});

describe("statements: switch", () => {
    it("reads cases, default in the middle and non-constant cases", () => {
        assert.equal(
            d1("switch (x) { case 1: a = 1; break; default: b = 2; case 'z': case y : c = 3; }"),
            "(Switch (Identifier x) " +
                "(SwitchCase (NumberLiteral 1) (ExpressionStatement (Assignment ASSIGN (Identifier a) (NumberLiteral 1))) (Break)) " +
                "(SwitchCase (ExpressionStatement (Assignment ASSIGN (Identifier b) (NumberLiteral 2)))) " +
                `(SwitchCase ${s("z")}) ` +
                "(SwitchCase (Identifier y) (ExpressionStatement (Assignment ASSIGN (Identifier c) (NumberLiteral 3)))))",
        );
    });

    it("uses the looser case boundary in both places", () => {
        assert.equal(
            d1("switch (x) { case 1: y = 1; case'a': z = 2; }"),
            "(Switch (Identifier x) (SwitchCase (NumberLiteral 1) (ExpressionStatement (Assignment ASSIGN (Identifier y) (NumberLiteral 1)))) " +
                `(SwitchCase ${s("a")} (ExpressionStatement (Assignment ASSIGN (Identifier z) (NumberLiteral 2)))))`,
        );
    });

    it("reads an empty switch and mixed case", () => {
        assert.equal(d1("switch (x) {}"), "(Switch (Identifier x))");
        assert.equal(
            d1("SWITCH (x) { CASE 1: DEFAULT: }"),
            "(Switch (Identifier x) (SwitchCase (NumberLiteral 1)) (SwitchCase))",
        );
    });
});

describe("statements: try", () => {
    it("reads typed, dotted, string and one-word catches and finally", () => {
        assert.equal(
            d1(
                "try { a = 1; } catch (MyApp.NotFound e) {} catch ('database' e) {} catch (any e) {} catch (e) {} finally {}",
            ),
            "(Try (Block (ExpressionStatement (Assignment ASSIGN (Identifier a) (NumberLiteral 1)))) " +
                "(Catch MyApp.NotFound (Identifier e) (Block)) (Catch database (Identifier e) (Block)) " +
                "(Catch any (Identifier e) (Block)) (Catch (Identifier e) (Block)) (Block))",
        );
    });

    it("reads a dotted or var-declared catch variable, as Lucee does", () => {
        assert.equal(
            d1("try {} catch (local.e) {} catch (any local.e) {} catch (java.net.BindException var e) {}"),
            "(Try (Block) (Catch (Member (Identifier local) (Identifier e)) (Block)) " +
                "(Catch any (Member (Identifier local) (Identifier e)) (Block)) " +
                "(Catch java.net.BindException declaresVar (Identifier e) (Block)))",
        );
        assert.equal(d1("try {} catch (var e) {}"), "(Try (Block) (Catch var (Identifier e) (Block)))");
    });

    it("normalises spaces in a dotted catch type and records where it starts", () => {
        const text = "try {} catch (a . b e) {}";
        const result = run(text);
        assert.deepEqual(result.errors, []);
        const node = result.root.body[0];
        assert.ok(node.kind === "Try");
        assert.equal(node.handlers[0].type, "a.b");
        assert.equal(node.handlers[0].typeStart, text.indexOf("a ."));
    });

    it("reads try with only finally, and rethrow in a catch", () => {
        assert.equal(d1("try {} finally {}"), "(Try (Block) (Block))");
        assert.equal(
            d1("TRY {} CATCH (e) { rethrow; }"),
            "(Try (Block) (Catch (Identifier e) (Block (ScriptTag rethrow statement))))",
        );
    });

    it("reports a try with neither catch nor finally", () => {
        const result = run("try {}");
        assert.equal(result.errors.length, 1);
        assert.equal(result.root.body[0].kind, "Try");
    });
});

describe("statements: return", () => {
    it("reads return with and without a value", () => {
        assert.equal(d1("return;"), "(Return)");
        assert.equal(d1("return 1"), "(Return (NumberLiteral 1))");
        assert.equal(d1("function f() { return }"), "(FunctionDeclaration (Identifier f) (Block (Return)))");
    });

    it("reads the value of a return from the next line", () => {
        assert.equal(d1("return\nx"), "(Return (Identifier x))");
    });

    it("keeps returnValue as a name", () => {
        assert.equal(
            d1("returnValue = 1"),
            "(ExpressionStatement (Assignment ASSIGN (Identifier returnValue) (NumberLiteral 1)))",
        );
    });
});

describe("statements: functions", () => {
    it("reads access, return type, modifiers and arguments", () => {
        assert.equal(
            d1(
                "public static string function f(required string name hint='n', numeric count = 1, opts : 2, any cb passby='value') output=false {}",
            ),
            "(FunctionDeclaration public [static] (TypeName string) (Identifier f) " +
                `(Parameter required (TypeName string) (Identifier name) (Attribute hint ${s("n")})) ` +
                "(Parameter (TypeName numeric) (Identifier count) (NumberLiteral 1)) " +
                "(Parameter (Identifier opts) (NumberLiteral 2)) " +
                `(Parameter (TypeName any) (Identifier cb) (Attribute passby ${s("value")})) ` +
                "(Attribute output (BooleanLiteral false)) (Block))",
        );
    });

    it("takes static, final and abstract in any order", () => {
        assert.equal(
            d1("string public static function f() {}"),
            "(FunctionDeclaration public [static] (TypeName string) (Identifier f) (Block))",
        );
        assert.equal(
            d1("final static private function g() {}"),
            "(FunctionDeclaration private [final static] (Identifier g) (Block))",
        );
        assert.equal(d1("abstract function h();"), "(FunctionDeclaration [abstract] (Identifier h))");
        assert.equal(
            d1("function function k() {}"),
            "(FunctionDeclaration (TypeName function) (Identifier k) (Block))",
        );
    });

    it("reads required and final arguments in either order, and required as a name", () => {
        assert.equal(
            d1("function f(final required a, required) {}"),
            "(FunctionDeclaration (Identifier f) (Parameter required final (Identifier a)) (Parameter (Identifier required)) (Block))",
        );
        assert.equal(
            d1("function f(com.acme.User u, string[] list) {}"),
            '(FunctionDeclaration (Identifier f) (Parameter (TypeName com.acme.User) (Identifier u)) (Parameter (TypeName "string[]") (Identifier list)) (Block))',
        );
    });

    it("reads a default followed by an attribute without a comma as Lucee does", () => {
        assert.equal(
            d1("function f(a=1 b=2) {}"),
            "(FunctionDeclaration (Identifier f) (Parameter (Identifier a) (NumberLiteral 1) (Attribute b (NumberLiteral 2))) (Block))",
        );
    });

    it("reads colon attributes", () => {
        assert.equal(
            d1("remote any function api() access:remote secured:admin returnformat='json' {}"),
            "(FunctionDeclaration remote (TypeName any) (Identifier api) (Attribute access (Identifier remote)) (Attribute secured:admin) " +
                `(Attribute returnformat ${s("json")}) (Block))`,
        );
        assert.equal(
            d1("function f() output:false {}"),
            "(FunctionDeclaration (Identifier f) (Attribute output (BooleanLiteral false)) (Block))",
        );
    });

    it("reads mixed case", () => {
        assert.equal(
            d1("FUNCTION F() { RETURN 1; }"),
            "(FunctionDeclaration (Identifier F) (Block (Return (NumberLiteral 1))))",
        );
        assert.equal(d1("PRIVATE FUNCTION a() {}"), "(FunctionDeclaration private (Identifier a) (Block))");
    });

    it("reads a dotted function name", () => {
        assert.equal(d1("function a.b() {}"), "(FunctionDeclaration (Identifier a.b) (Block))");
    });

    it("attaches the doc comment, and starts the function at it", () => {
        const doc = "/** Adds two numbers.\n * @a.hint first\n * @b.hint second */";
        const text = `x = 1;\n${doc}\n// a note\npublic numeric function add(required numeric a, numeric b = 0) { return a; }`;
        const result = run(text);
        assert.deepEqual(result.errors, []);
        const fn = result.root.body[1];
        assert.ok(fn.kind === "FunctionDeclaration");
        assert.equal(fn.docComment?.text, doc);
        assert.equal(fn.start, text.indexOf("/**"));
    });

    it("attaches only the last doc comment, and not inside a function body", () => {
        const text = "/** one */ /** two */ function f() { /** three */ function g() {} }";
        const result = run(text);
        const fn = result.root.body[0];
        assert.ok(fn.kind === "FunctionDeclaration");
        assert.equal(fn.docComment?.text, "/** two */");
        const inner = fn.body?.body[0];
        assert.ok(inner?.kind === "FunctionDeclaration");
        assert.equal(inner.docComment, undefined);
    });

    it("does not attach a doc comment across a statement", () => {
        const result = run("/** doc */ x = 1; function f() {}");
        const fn = result.root.body[1];
        assert.ok(fn.kind === "FunctionDeclaration");
        assert.equal(fn.docComment, undefined);
    });

    it("reads function signatures in an interface", () => {
        assert.equal(
            d1("interface { function f(); function g()\n function h() {} }"),
            "(ComponentDeclaration interface (Block (FunctionDeclaration (Identifier f)) (FunctionDeclaration (Identifier g)) (FunctionDeclaration (Identifier h) (Block))))",
        );
    });

    it("keeps a java function body as raw text", () => {
        const text = "numeric function fastAdd(numeric a) type='java' { return a + \"}\"; }";
        const result = run(text);
        assert.deepEqual(result.errors, []);
        const fn = result.root.body[0];
        assert.ok(fn.kind === "FunctionDeclaration");
        assert.deepEqual([fn.body?.start, fn.body?.end, fn.body?.body.length], [text.indexOf("{"), text.length, 0]);
    });
});

describe("statements: components", () => {
    it("reads a component with attributes, properties and a static block", () => {
        assert.equal(
            d1("component extends='a.b' implements='c' { property name='x' type='string'; static { } }"),
            `(ComponentDeclaration component (Attribute extends ${s("a.b")}) (Attribute implements ${s("c")}) ` +
                `(Block (ScriptTag property statement (Attribute name ${s("x")}) (Attribute type ${s("string")})) (StaticBlock (Block))))`,
        );
    });

    it("reads the brief's component with double quotes", () => {
        const result = run('component extends="a.b" implements="c" { property name="x" type="string"; static { } }');
        assert.deepEqual(result.errors, []);
        const c = result.root.body[0];
        assert.ok(c.kind === "ComponentDeclaration");
        assert.deepEqual(
            c.attributes.map((a) => a.name),
            ["extends", "implements"],
        );
        assert.deepEqual(
            c.body.body.map((b) => b.kind),
            ["ScriptTag", "StaticBlock"],
        );
    });

    it("reads bare attribute values as unquoted values", () => {
        assert.equal(
            d1("component extends=a.b accessors=true persistent {}"),
            "(ComponentDeclaration component (Attribute extends (UnquotedValue a.b)) (Attribute accessors (UnquotedValue true)) (Attribute persistent) (Block))",
        );
    });

    it("reads abstract and final components and sub-components", () => {
        assert.equal(d1("abstract component {}"), "(ComponentDeclaration component [abstract] (Block))");
        assert.equal(d1("FINAL COMPONENT {}"), "(ComponentDeclaration component [final] (Block))");
        assert.deepEqual(d("component { function main() {} }\ncomponent Helper { }\ncomponent name='Other' { }"), [
            "(ComponentDeclaration component (Block (FunctionDeclaration (Identifier main) (Block))))",
            "(ComponentDeclaration component (Attribute Helper) (Block))",
            `(ComponentDeclaration component (Attribute name ${s("Other")}) (Block))`,
        ]);
    });

    it("keeps component as a name in an assignment", () => {
        assert.equal(
            d1("component = 1;"),
            "(ExpressionStatement (Assignment ASSIGN (Identifier component) (NumberLiteral 1)))",
        );
    });

    it("attaches the doc comment to the component", () => {
        const result = run("/** A thing. */\ncomponent {}");
        const c = result.root.body[0];
        assert.ok(c.kind === "ComponentDeclaration");
        assert.equal(c.docComment?.text, "/** A thing. */");
        assert.equal(c.start, 0);
    });

    it("reads properties with implicit attributes", () => {
        assert.equal(
            d1("component { property string name; }"),
            "(ComponentDeclaration component (Block (ScriptTag property statement (Attribute string implicit type) (Attribute name implicit name))))",
        );
        assert.equal(
            d1("component { property com.acme.Address address; }"),
            "(ComponentDeclaration component (Block (ScriptTag property statement (Attribute com.acme.Address implicit type) (Attribute address implicit name))))",
        );
        assert.equal(
            d1("component { property age; }"),
            "(ComponentDeclaration component (Block (ScriptTag property statement (Attribute age implicit name))))",
        );
        assert.equal(
            d1("component { property name='id' required; }"),
            `(ComponentDeclaration component (Block (ScriptTag property statement (Attribute name ${s("id")}) (Attribute required))))`,
        );
    });

    it("attaches a doc comment to a property", () => {
        const result = run("component { /** The id. */ property id; }");
        const c = result.root.body[0];
        assert.ok(c.kind === "ComponentDeclaration");
        const p = c.body.body[0];
        assert.ok(p.kind === "ScriptTag");
        assert.equal(p.docComment?.text, "/** The id. */");
    });

    it("reads member modifiers on assignments in a component", () => {
        assert.equal(
            d1("component { private x = 1; public final VERSION = 'v'; }"),
            "(ComponentDeclaration component (Block (ExpressionStatement private (Assignment ASSIGN (Identifier x) (NumberLiteral 1))) " +
                `(ExpressionStatement public [final] (Assignment ASSIGN (Identifier VERSION) ${s("v")}))))`,
        );
    });

    it("reads a static block with assignments", () => {
        assert.equal(
            d1("component { static { x = 1; } }"),
            "(ComponentDeclaration component (Block (StaticBlock (Block (ExpressionStatement (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))))))",
        );
    });

    it("reads import statements", () => {
        assert.deepEqual(d("import java:java.util.List;\nimport com.acme.*;\nimport 'com.acme.User'\ncomponent {}"), [
            "(Import java:java.util.List)",
            "(Import com.acme.*)",
            "(Import com.acme.User)",
            "(ComponentDeclaration component (Block))",
        ]);
        const text = "import 'a.b';";
        const node = run(text).root.body[0];
        assert.ok(node.kind === "Import");
        assert.deepEqual([node.pathStart, node.pathEnd], [8, 11]);
    });
});

describe("statements: param", () => {
    it("reads named attributes", () => {
        assert.equal(
            d1("param name='x' default='1';"),
            `(ScriptTag param statement (Attribute name ${s("x")}) (Attribute default ${s("1")}))`,
        );
        assert.equal(
            d1("param name='x', default=1"),
            `(ScriptTag param statement (Attribute name ${s("x")}) (Attribute default (NumberLiteral 1)))`,
        );
    });

    it("reads the shorthand heads", () => {
        assert.equal(d1("param x = 1;"), "(ScriptTag param statement (Attribute x implicit name (NumberLiteral 1)))");
        assert.equal(
            d1("param numeric y = 2;"),
            "(ScriptTag param statement (Attribute numeric implicit type) (Attribute y implicit name (NumberLiteral 2)))",
        );
        assert.equal(
            d1("param string form.email;"),
            "(ScriptTag param statement (Attribute string implicit type) (Attribute form.email implicit name))",
        );
        assert.equal(
            d1("param url.page default=1;"),
            "(ScriptTag param statement (Attribute url.page implicit name) (Attribute default (NumberLiteral 1)))",
        );
    });

    it("says whether one implicit word is the name or the type", () => {
        assert.equal(d1("param x;"), "(ScriptTag param statement (Attribute x implicit name))");
        assert.equal(
            d1("param name='x' numeric;"),
            `(ScriptTag param statement (Attribute name ${s("x")}) (Attribute numeric implicit type))`,
        );
        assert.equal(
            d1("param x min=0 numeric;"),
            "(ScriptTag param statement (Attribute x implicit name) (Attribute min (NumberLiteral 0)) (Attribute numeric implicit type))",
        );
        assert.equal(
            d1("component { property foo.Bar name='x'; }"),
            `(ComponentDeclaration component (Block (ScriptTag property statement (Attribute foo.Bar implicit type) (Attribute name ${s("x")}))))`,
        );
    });

    it("falls back to an expression when it isn't a param", () => {
        assert.equal(
            d1("param = 5;"),
            "(ExpressionStatement (Assignment ASSIGN (Identifier param) (NumberLiteral 5)))",
        );
    });
});

describe("statements: tags in script", () => {
    it("reads a multiple-attribute tag with a body", () => {
        assert.equal(
            d1("lock name='x' timeout=5 { }"),
            `(ScriptTag lock statement (Attribute name ${s("x")}) (Attribute timeout (NumberLiteral 5)) (Block))`,
        );
        assert.equal(
            d1("savecontent variable='s' { }"),
            `(ScriptTag savecontent statement (Attribute variable ${s("s")}) (Block))`,
        );
        assert.equal(
            d1("http url='u' method='get' { httpparam name='a' value='b'; }"),
            `(ScriptTag http statement (Attribute url ${s("u")}) (Attribute method ${s("get")}) ` +
                `(Block (ScriptTag httpparam statement (Attribute name ${s("a")}) (Attribute value ${s("b")}))))`,
        );
    });

    it("reads a tag name with no attribute and no ; as an expression (02 §5.3 step 7)", () => {
        assert.deepEqual(d("query\n    .newQuery();\nlock;"), [
            "(ExpressionStatement (Call (Member (Identifier query) (Identifier newQuery))))",
            "(ScriptTag lock statement)",
        ]);
        assert.equal(d1("if (a) { lock\n}"), "(If (Identifier a) (Block (ExpressionStatement (Identifier lock))))");
    });

    it("reads throw (…) as a call of throw() when its single value has an error (02 §5.2 step 8)", () => {
        assert.equal(
            d1('throw ( type=( t ), message="m" );'),
            `(ExpressionStatement (Call (Identifier throw) (Argument type = (Paren (Identifier t))) (Argument message = (StringLiteral "\\"" (StringText m)))))`,
        );
    });

    it("reads the call form", () => {
        assert.equal(d1("cflock(name='x') { }"), `(ScriptTag lock call (Argument name = ${s("x")}) (Block))`);
        assert.equal(
            d1("cflock(name='x', timeout:5, readonly) {}"),
            `(ScriptTag lock call (Argument name = ${s("x")}) (Argument timeout : (NumberLiteral 5)) (Argument (Identifier readonly)) (Block))`,
        );
        assert.equal(d1("cfabort;"), "(ScriptTag abort call)");
        assert.equal(d1("CFHTTPPARAM(name='a');"), `(ScriptTag httpparam call (Argument name = ${s("a")}))`);
    });

    it("reads single-attribute tags", () => {
        assert.equal(
            d1("include 'a.cfm';"),
            `(ScriptTag include statement (Attribute template implicit ${s("a.cfm")}))`,
        );
        assert.equal(d1("abort;"), "(ScriptTag abort statement)");
        assert.equal(d1("abort 'why';"), `(ScriptTag abort statement (Attribute showerror implicit ${s("why")}))`);
        assert.equal(d1("throw 'm';"), `(ScriptTag throw statement (Attribute message implicit ${s("m")}))`);
        assert.equal(
            d1("throw message='m' type='t';"),
            `(ScriptTag throw statement (Attribute message ${s("m")}) (Attribute type ${s("t")}))`,
        );
        // Named attributes in parentheses after a space (02 §5.2 step 4); a value in parentheses stays one.
        assert.equal(
            d1("throw (message='m' type='t');"),
            `(ScriptTag throw statement (Attribute message ${s("m")}) (Attribute type ${s("t")}))`,
        );
        assert.equal(d1("throw ('m');"), `(ScriptTag throw statement (Attribute message implicit (Paren ${s("m")})))`);
        assert.deepEqual(
            run("throw (message='m';").errors.map((e) => e.message),
            ['expected ")"'],
        );
        assert.equal(d1("exit"), "(ScriptTag exit statement)");
        assert.equal(
            d1("INCLUDE 'x' runonce=true;"),
            `(ScriptTag include statement (Attribute template implicit ${s("x")}) (Attribute runonce (BooleanLiteral true)))`,
        );
    });

    it("takes an optional single value only from the same line", () => {
        assert.deepEqual(d("abort\n'x';"), ["(ScriptTag abort statement)", `(ExpressionStatement ${s("x")})`]);
    });

    it("keeps tag names as expressions when they are assigned or called", () => {
        assert.equal(d1("lock = 1;"), "(ExpressionStatement (Assignment ASSIGN (Identifier lock) (NumberLiteral 1)))");
        assert.equal(
            d1("abort = 1;"),
            "(ExpressionStatement (Assignment ASSIGN (Identifier abort) (NumberLiteral 1)))",
        );
        assert.equal(d1("include;"), "(ExpressionStatement (Identifier include))");
        assert.equal(run("http('x');").root.body[0].kind, "ExpressionStatement");
        assert.equal(run("cfwhatever = 1;").root.body[0].kind, "ExpressionStatement");
        assert.equal(
            d1("import = 1;"),
            "(ExpressionStatement (Assignment ASSIGN (Identifier import) (NumberLiteral 1)))",
        );
        assert.equal(run("import(1);").root.body[0].kind, "ExpressionStatement");
        // The statement rule declines; what the expression becomes is up to the expression parser.
        for (const text of ["import += 1;", "import -1;", "lock += 1;", "abort -1;", "cfabort = 1;"]) {
            const kinds = run(text).root.body.map((b) => b.kind);
            assert.equal(kinds[0], "ExpressionStatement", text);
            assert.ok(!kinds.includes("Import") && !kinds.includes("ScriptTag"), text);
        }
    });

    it("keeps keywords and declaration words as names when they are assigned", () => {
        for (const word of [
            "if",
            "while",
            "for",
            "switch",
            "function",
            "static",
            "final",
            "abstract",
            "var",
            "param",
            "break",
            "continue",
            "component",
            "interface",
            "include",
            "throw",
        ]) {
            assert.equal(
                d1(`${word} = 1;`),
                `(ExpressionStatement (Assignment ASSIGN (Identifier ${word}) (NumberLiteral 1)))`,
                word,
            );
        }
        assert.equal(
            d1("component { property = 1; static = 2; final = 3; }"),
            "(ComponentDeclaration component (Block (ExpressionStatement (Assignment ASSIGN (Identifier property) (NumberLiteral 1))) " +
                "(ExpressionStatement (Assignment ASSIGN (Identifier static) (NumberLiteral 2))) " +
                "(ExpressionStatement (Assignment ASSIGN (Identifier final) (NumberLiteral 3)))))",
        );
    });

    it("reads extension and custom tags", () => {
        assert.equal(d1("dump var=x;"), "(ScriptTag dump statement (Attribute var (Identifier x)))");
        assert.equal(d1("cf_foo(a=1);"), "(ScriptTag _foo call (Argument a = (NumberLiteral 1)))");
    });

    it("captures a tag island with its range", () => {
        const island = "```<cfoutput>#x#</cfoutput>```";
        const text = `x = 1;\n${island}\ny = 2;`;
        const result = run(text);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(
            result.root.body.map((b) => b.kind),
            ["ExpressionStatement", "TagIsland", "ExpressionStatement"],
        );
        const node = result.root.body[1];
        assert.ok(node.kind === "TagIsland");
        assert.deepEqual([node.start, node.end], [7, 7 + island.length]);
        const body = node.body;
        assert.equal(body[0].start, 10);
        assert.equal(body[body.length - 1].end, 7 + island.length - 3);
    });

    it("keeps six backticks inside a tag island", () => {
        const text = "```a``````b```";
        const result = run(text);
        assert.deepEqual(result.errors, []);
        assert.deepEqual([result.root.body[0].start, result.root.body[0].end], [0, text.length]);
    });

    it("reports an unclosed tag island once", () => {
        const result = run("```<b>");
        assert.equal(result.errors.length, 1);
        assert.equal(result.errors[0].code, "unclosed");
    });

    it("attaches a doc comment to a tag in a component", () => {
        const result = run("component { /** x */ lock name='a' timeout=1 { } }");
        const c = result.root.body[0];
        assert.ok(c.kind === "ComponentDeclaration");
        const tag = c.body.body[0];
        assert.ok(tag.kind === "ScriptTag");
        assert.equal(tag.docComment?.text, "/** x */");
    });
});

describe("statements: cfscript", () => {
    it("stops at </cfscript> and leaves it to the template parser", () => {
        const text = "x = 1; if (a) { y = 2; </cfscript> rest";
        const ctx = new ParserContext(text, { tags: TEST_TAGS, unquotedAttributeAsString: true });
        const body = parseScript(ctx, "</cfscript>");
        assert.equal(ctx.pos, text.indexOf("</cfscript>"));
        assert.deepEqual(
            body.map((b) => b.kind),
            ["ExpressionStatement", "If"],
        );
        assert.equal(ctx.errors.length, 1, "the unclosed block");
    });
});

describe("statements: recovery", () => {
    it("finds the next statement after a missing )", () => {
        const text = "if (a { b = 1; } c = 2;";
        const result = run(text);
        assert.equal(result.errors.length, 1);
        assert.deepEqual(
            result.root.body.map((b) => dump(b, text)),
            [
                "(If (Identifier a) (Block (ExpressionStatement (Assignment ASSIGN (Identifier b) (NumberLiteral 1)))))",
                "(ExpressionStatement (Assignment ASSIGN (Identifier c) (NumberLiteral 2)))",
            ],
        );
    });

    it("reports an unclosed { at the end of the file once", () => {
        for (const text of ["function f() {\n x = 1;", "if (a) { while (b) { c = 1;", "{"]) {
            const result = run(text);
            assert.equal(result.errors.length, 1, text);
            assert.equal(result.errors[0].code, "unclosed", text);
        }
    });

    it("keeps the body of a function that misses its name", () => {
        const result = run("public function (a) { return a; }");
        assert.equal(result.errors.length, 1);
        assert.equal(
            dump(result.root.body[0]),
            '(FunctionDeclaration public (Missing "a function name") (Parameter (Identifier a)) (Block (Return (Identifier a))))',
        );
    });

    it("skips a stray } at the top level with one error", () => {
        const text = "x = 1; } y = 2;";
        const result = run(text);
        assert.equal(result.errors.length, 1);
        assert.equal(result.errors[0].code, "unexpected");
        assert.deepEqual(
            result.root.body.map((b) => b.kind),
            ["ExpressionStatement", "ErrorNode", "ExpressionStatement"],
        );
    });

    it("skips text that can't start a statement up to a sync point", () => {
        const result = run(") ) x\nif (a) {}");
        assert.equal(result.errors.length, 1);
        assert.equal(result.root.body[result.root.body.length - 1].kind, "If");
    });

    it("ends a property without a semicolon at the line where it went wrong", () => {
        const result = run("component {\n property name='x'\n function f() {}\n}");
        assert.equal(result.errors.length, 1);
        const c = result.root.body[0];
        assert.ok(c.kind === "ComponentDeclaration");
        assert.deepEqual(
            c.body.body.map((b) => b.kind),
            ["ScriptTag", "FunctionDeclaration"],
        );
    });

    it("accepts a property without a semicolon before }", () => {
        assert.equal(
            d1("component { property name='x' }"),
            `(ComponentDeclaration component (Block (ScriptTag property statement (Attribute name ${s("x")}))))`,
        );
    });

    it("never hangs or throws on garbage", () => {
        for (const text of [
            "}}}{{{",
            "function",
            "function f(",
            "for (",
            "switch (x) { y = 1; case",
            "try",
            "catch (e) {}",
            "if",
            "else",
            "param",
            "property x",
            "component extends=",
            "cflock(",
            "```",
            "a: b: c:",
            "do",
            "import",
            "break 1 2",
            "return )",
        ]) {
            run(text);
        }
    });

    it("stops nesting at the depth limit with one tooDeep error", () => {
        const text = "{".repeat(2000) + "x = 1;" + "}".repeat(2000);
        const result = run(text);
        assert.deepEqual(
            result.errors.map((e) => e.code),
            ["tooDeep"],
        );
        assert.equal(result.root.body.length, 1);
    });
});
