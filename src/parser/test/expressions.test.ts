import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    type ErrorCode,
    type Expression,
    type ParseOptions,
    type ParseResult,
    type Statement,
    LineIndex,
} from "../index";
import {
    ParserContext,
    parseExpression,
    setPrescanBudgetForTesting,
    type ContextFlags,
    type ExpressionStops,
} from "../internal";
import { TEST_TAGS, checkInvariants, dump, parseText } from "./helpers";

const OPTIONS: Required<ParseOptions> = { tags: TEST_TAGS, unquotedAttributeAsString: true };

interface Parsed {
    expression: Expression;
    /** `dump()` of the expression. */
    tree: string;
    /** Where the expression parser stopped. */
    pos: number;
    /** The errors of the expression parser alone. */
    codes: ErrorCode[];
}

/**
 * Parses one expression at the start of `text`, checks the invariants of a script file that
 * holds it (the text after it becomes an error node) and returns it.
 */
function expr(text: string, stops?: ExpressionStops, flags?: Partial<ContextFlags>): Parsed {
    const ctx = new ParserContext(text, OPTIONS);
    Object.assign(ctx.flags, flags);
    const expression = parseExpression(ctx, stops);
    const pos = ctx.pos;
    const codes = ctx.errors.map((error) => error.code);
    const body: Statement[] = [{ kind: "ExpressionStatement", start: 0, end: pos, expression }];
    const rest = ctx.recover(() => false);
    if (rest) {
        body.push(rest);
    }
    const result: ParseResult = {
        text,
        kind: "script",
        root: { kind: "ScriptFile", start: 0, end: text.length, body },
        tokens: ctx.tokens,
        errors: ctx.errors,
        lineIndex: new LineIndex(text),
    };
    checkInvariants(result);
    return { expression, tree: dump(expression), pos, codes };
}

/** Asserts that `text` is one whole expression with no errors, and returns its dump. */
function tree(text: string, stops?: ExpressionStops): string {
    const parsed = expr(text, stops);
    assert.deepEqual(parsed.codes, [], `errors in ${JSON.stringify(text)}`);
    assert.equal(parsed.pos, text.length, `${JSON.stringify(text)} stopped at ${parsed.pos}`);
    return parsed.tree;
}

const A = "(Identifier a)";
const B = "(Identifier b)";
const C = "(Identifier c)";
const Q = JSON.stringify('"');

function bin(op: string, left: string, right: string): string {
    return `(Binary ${op} ${left} ${right})`;
}

function num(raw: string): string {
    return `(NumberLiteral ${raw})`;
}

describe("expressions: operators", () => {
    const operators: [string, string][] = [
        ["==", "EQ"],
        ["===", "STRICT_EQ"],
        ["!=", "NEQ"],
        ["!==", "STRICT_NEQ"],
        ["<>", "NEQ"],
        ["<", "LT"],
        ["<=", "LTE"],
        [">", "GT"],
        [">=", "GTE"],
        ["eq", "EQ"],
        ["equal", "EQ"],
        ["is", "EQ"],
        ["neq", "NEQ"],
        ["not equal", "NEQ"],
        ["is not", "NEQ"],
        ["gt", "GT"],
        ["greater than", "GT"],
        ["gte", "GTE"],
        ["ge", "GTE"],
        ["greater than or equal to", "GTE"],
        ["lt", "LT"],
        ["less than", "LT"],
        ["lte", "LTE"],
        ["le", "LTE"],
        ["less than or equal to", "LTE"],
        ["contains", "CONTAINS"],
        ["ct", "CONTAINS"],
        ["does not contain", "NOT_CONTAINS"],
        ["nct", "NOT_CONTAINS"],
        ["&", "CONCAT"],
        ["+", "PLUS"],
        ["-", "MINUS"],
        ["*", "MULTIPLY"],
        ["/", "DIVIDE"],
        ["\\", "INTDIV"],
        ["%", "MODULUS"],
        ["mod", "MODULUS"],
        ["^", "EXPONENT"],
        ["exp", "EXPONENT"],
        ["and", "AND"],
        ["&&", "AND"],
        ["or", "OR"],
        ["||", "OR"],
        ["xor", "XOR"],
        ["eqv", "EQV"],
        ["imp", "IMP"],
    ];

    for (const [op, name] of operators) {
        it(`a ${op} b is ${name}`, () => {
            assert.equal(tree(`a ${op} b`), bin(name, A, B));
        });
        if (/[a-z]/.test(op)) {
            const upper = op.toUpperCase();
            const mixed = op.replace(/\b[a-z]/g, (c) => c.toUpperCase());
            it(`a ${upper} b and a ${mixed} b are ${name}`, () => {
                assert.equal(tree(`a ${upper} b`), bin(name, A, B));
                assert.equal(tree(`a ${mixed} b`), bin(name, A, B));
            });
        }
    }

    it("symbol operators need no spaces", () => {
        assert.equal(tree("a+b"), bin("PLUS", A, B));
        assert.equal(tree("a&b"), bin("CONCAT", A, B));
        assert.equal(tree("a<b"), bin("LT", A, B));
    });

    it("multi-word operators may span lines", () => {
        assert.equal(tree("a is\nnot b"), bin("NEQ", A, B));
        assert.equal(tree("a greater\r\nthan b"), bin("GT", A, B));
    });
});

describe("expressions: precedence", () => {
    it("assignment is right associative", () => {
        assert.equal(tree("a = b = c"), `(Assignment ASSIGN ${A} (Assignment ASSIGN ${B} ${C}))`);
    });

    it("the ternary takes assignments in its branches", () => {
        assert.equal(tree("a ? b : c"), `(Conditional ${A} ${B} ${C})`);
        assert.equal(
            tree("a ? b : c ? d : e"),
            `(Conditional ${A} ${B} (Conditional ${C} (Identifier d) (Identifier e)))`,
        );
        assert.equal(
            tree("c ? x = 1 : y = 2"),
            `(Conditional ${C} (Assignment ASSIGN (Identifier x) ${num("1")}) (Assignment ASSIGN (Identifier y) ${num("2")}))`,
        );
        assert.equal(tree("x = a ? b : c"), `(Assignment ASSIGN (Identifier x) (Conditional ${A} ${B} ${C}))`);
    });

    it("Elvis is right associative", () => {
        assert.equal(tree("a ?: b"), bin("ELVIS", A, B));
        assert.equal(tree("a ?: b ?: c"), bin("ELVIS", A, bin("ELVIS", B, C)));
        assert.equal(tree("a ? : b"), bin("ELVIS", A, B));
    });

    it("the ternary condition binds looser than imp", () => {
        assert.equal(tree("a imp b ? c : a"), `(Conditional ${bin("IMP", A, B)} ${C} ${A})`);
    });

    it("imp < eqv < xor < or < and", () => {
        assert.equal(tree("a imp b eqv c"), bin("IMP", A, bin("EQV", B, C)));
        assert.equal(tree("a eqv b xor c"), bin("EQV", A, bin("XOR", B, C)));
        assert.equal(tree("a xor b or c"), bin("XOR", A, bin("OR", B, C)));
        assert.equal(tree("a or b and c"), bin("OR", A, bin("AND", B, C)));
        assert.equal(tree("a || b && c"), bin("OR", A, bin("AND", B, C)));
        assert.equal(tree("a and b imp c"), bin("IMP", bin("AND", A, B), C));
    });

    it("not binds looser than comparison and tighter than and", () => {
        assert.equal(tree("!a == b"), `(Unary NOT ${bin("EQ", A, B)})`);
        assert.equal(tree("not a eq 1"), `(Unary NOT ${bin("EQ", A, num("1"))})`);
        assert.equal(tree("NOT a"), `(Unary NOT ${A})`);
        assert.equal(tree("not not a"), `(Unary NOT (Unary NOT ${A}))`);
        assert.equal(tree("a and not b"), bin("AND", A, `(Unary NOT ${B})`));
        assert.equal(tree("!a && b"), bin("AND", `(Unary NOT ${A})`, B));
        assert.equal(tree("not(a)"), `(Unary NOT (Paren ${A}))`);
    });

    it("not followed by a letter is an identifier", () => {
        assert.equal(tree("nothing"), "(Identifier nothing)");
    });

    it("! is not an operand of a comparison, as in Lucee", () => {
        assert.deepEqual(expr("a == !b").codes, ["expected"]);
    });

    it("comparisons chain left to right", () => {
        assert.equal(tree("a lt b lt c"), bin("LT", bin("LT", A, B), C));
    });

    it("comparison binds looser than concatenation", () => {
        assert.equal(tree("a & b eq c"), bin("EQ", bin("CONCAT", A, B), C));
    });

    it("concatenation binds looser than addition", () => {
        assert.equal(tree("a & b + c"), bin("CONCAT", A, bin("PLUS", B, C)));
    });

    it("mod binds tighter than + and looser than *", () => {
        assert.equal(tree("1 + 7 mod 4"), bin("PLUS", num("1"), bin("MODULUS", num("7"), num("4"))));
        assert.equal(tree("10 % 4 * 2"), bin("MODULUS", num("10"), bin("MULTIPLY", num("4"), num("2"))));
    });

    it("* binds looser than ^", () => {
        assert.equal(tree("a * b ^ c"), bin("MULTIPLY", A, bin("EXPONENT", B, C)));
    });

    it("^ is left associative", () => {
        assert.equal(tree("2 ^ 3 ^ 2"), bin("EXPONENT", bin("EXPONENT", num("2"), num("3")), num("2")));
    });

    it("a unary sign binds tighter than ^", () => {
        assert.equal(tree("-2 ^ 2"), bin("EXPONENT", `(Unary NEGATE ${num("2")})`, num("2")));
        assert.equal(tree("+a"), `(Unary PLUS ${A})`);
    });

    it("a sign takes a primary, not another sign", () => {
        assert.deepEqual(expr("- -5").codes, ["expected"]);
        assert.equal(tree("!-a"), `(Unary NOT (Unary NEGATE ${A}))`);
    });

    it("pre- and post-increment", () => {
        assert.equal(tree("a++"), `(Update ++ ${A})`);
        assert.equal(tree("a--"), `(Update -- ${A})`);
        assert.equal(tree("++a"), `(Update ++ prefix ${A})`);
        assert.equal(tree("--a.b"), `(Update -- prefix (Member ${A} ${B}))`);
        assert.equal(tree("a++ + b"), bin("PLUS", `(Update ++ ${A})`, B));
        assert.equal(tree("a - -b"), bin("MINUS", A, `(Unary NEGATE ${B})`));
    });

    it("postfix and prefix on a non-variable parse without an error, as Lucee runs them", () => {
        assert.equal(tree("5++"), `(Update ++ ${num("5")})`);
        assert.equal(tree("++5"), `(Update ++ prefix ${num("5")})`);
        assert.equal(tree("."), num("."));
    });

    it("a--b is a-- and then b", () => {
        const parsed = expr("a--b");
        assert.equal(parsed.tree, `(Update -- ${A})`);
        assert.equal(parsed.pos, 3);
    });

    it("member chains are left associative", () => {
        assert.equal(
            tree('a.b[c].d()["e"]'),
            `(Index (Call (Member (Index (Member ${A} ${B}) ${C}) (Identifier d))) (StringLiteral ${Q} (StringText e)))`,
        );
    });
});

describe("expressions: tokens", () => {
    function kinds(text: string): string[] {
        const ctx = new ParserContext(text, OPTIONS);
        parseExpression(ctx);
        return ctx.tokens.map((token) => `${token.kind}:${text.slice(token.start, token.end)}`);
    }

    it("a multi-word operator is one operator token per word", () => {
        assert.deepEqual(kinds("a is  not b"), [
            "identifier:a",
            "whitespace: ",
            "operator:is",
            "whitespace:  ",
            "operator:not",
            "whitespace: ",
            "identifier:b",
        ]);
    });

    it("strings, interpolations and keywords", () => {
        assert.deepEqual(kinds('x = "a#b#" & true'), [
            "identifier:x",
            "whitespace: ",
            "operator:=",
            "whitespace: ",
            'stringQuote:"',
            "stringText:a",
            "hash:#",
            "identifier:b",
            "hash:#",
            'stringQuote:"',
            "whitespace: ",
            "operator:&",
            "whitespace: ",
            "keyword:true",
        ]);
    });

    it("never splits an emoji", () => {
        assert.equal(tree('"😀#a#😀"'), `(StringLiteral ${Q} (StringText 😀) (Interpolation ${A}) (StringText 😀))`);
    });
});

describe("expressions: word boundaries", () => {
    it("letter-boundary words may be followed by a digit", () => {
        assert.equal(tree("x mod2"), bin("MODULUS", "(Identifier x)", num("2")));
        assert.equal(tree("a and1"), bin("AND", A, num("1")));
    });

    it("comparison words may not", () => {
        const parsed = expr("a eq1");
        assert.equal(parsed.tree, A);
        assert.equal(parsed.pos, 1);
    });

    it("equals, a lone greater and a comment between words are not operators", () => {
        assert.equal(expr("a equals b").pos, 1);
        assert.equal(expr("a greater b").pos, 1);
        assert.equal(expr("a greater /* x */ than b").pos, 1);
    });

    it("is not needs a word boundary after not", () => {
        assert.equal(tree("a is notable"), bin("EQ", A, "(Identifier notable)"));
    });

    it("word operators are identifiers in operand position", () => {
        assert.equal(tree("mod mod 2"), bin("MODULUS", "(Identifier mod)", num("2")));
        assert.equal(tree("contains"), "(Identifier contains)");
    });
});

describe("expressions: assignments", () => {
    const compound: [string, string][] = [
        ["+=", "PLUS_ASSIGN"],
        ["-=", "MINUS_ASSIGN"],
        ["*=", "MULTIPLY_ASSIGN"],
        ["/=", "DIVIDE_ASSIGN"],
        ["\\=", "INTDIV_ASSIGN"],
        ["&=", "CONCAT_ASSIGN"],
        ["%=", "MODULUS_ASSIGN"],
        ["mod=", "MODULUS_ASSIGN"],
        ["MOD=", "MODULUS_ASSIGN"],
    ];
    for (const [op, name] of compound) {
        it(`a ${op} 1 is ${name}`, () => {
            assert.equal(tree(`a ${op} 1`), `(Assignment ${name} ${A} ${num("1")})`);
        });
    }

    it("compound assignments are right associative and take a full expression", () => {
        assert.equal(tree("a += b -= 1"), `(Assignment PLUS_ASSIGN ${A} (Assignment MINUS_ASSIGN ${B} ${num("1")}))`);
        assert.equal(
            tree("a += b ? 1 : 2"),
            `(Assignment PLUS_ASSIGN ${A} (Conditional ${B} ${num("1")} ${num("2")}))`,
        );
    });

    it("a compound assignment binds to the operand at its level", () => {
        assert.equal(tree("a & b += 1"), bin("CONCAT", A, `(Assignment PLUS_ASSIGN ${B} ${num("1")})`));
        assert.equal(tree("(a) += 1"), `(Assignment PLUS_ASSIGN (Paren ${A}) ${num("1")})`);
        assert.equal(tree("f() += 1"), `(Assignment PLUS_ASSIGN (Call (Identifier f)) ${num("1")})`);
    });

    it("a compound assignment to an operator result or a literal is an error, as in Lucee", () => {
        assert.deepEqual(expr("a + b += 1").codes, ["unexpected"]);
        assert.deepEqual(expr('"a" += 1').codes, ["unexpected"]);
    });

    it("mod = is mod followed by a missing operand", () => {
        assert.deepEqual(expr("x mod = 3").codes, ["expected"]);
    });

    it("assignments inside parentheses and to dynamic names", () => {
        assert.equal(tree("(x = 5)"), `(Paren (Assignment ASSIGN (Identifier x) ${num("5")}))`);
        assert.equal(
            tree('"a#b#" = 1'),
            `(Assignment ASSIGN (StringLiteral ${Q} (StringText a) (Interpolation ${B})) ${num("1")})`,
        );
    });

    it("== is never an assignment", () => {
        assert.equal(tree("a == b"), bin("EQ", A, B));
    });
});

describe("expressions: literals", () => {
    it("numbers", () => {
        assert.equal(tree(".5"), num(".5"));
        assert.equal(tree("5."), num("5."));
        assert.equal(tree("1e3"), num("1e3"));
        assert.equal(tree("1.5e-3"), num("1.5e-3"));
        assert.equal(tree("2E+4"), num("2E+4"));
        assert.equal(tree("007"), num("007"));
    });

    it("an exponent needs digits, and no exponent after a bare dot", () => {
        assert.equal(expr("1e").pos, 1);
        const parsed = expr("1.e5");
        assert.equal(parsed.tree, num("1."));
        assert.equal(parsed.pos, 2);
    });

    it("strings with doubled quotes and hashes", () => {
        assert.equal(tree("'it''s'"), "(StringLiteral ' (StringText it's))");
        assert.equal(tree('"say ""hi"""'), `(StringLiteral ${Q} (StringText ${JSON.stringify('say "hi"')}))`);
        assert.equal(tree('"a##b"'), `(StringLiteral ${Q} (StringText a#b))`);
        assert.equal(tree('""'), `(StringLiteral ${Q})`);
        assert.equal(tree("'a\"b'"), `(StringLiteral ' (StringText ${JSON.stringify('a"b')}))`);
    });

    it("strings may span lines", () => {
        assert.equal(tree('"a\nb"'), `(StringLiteral ${Q} (StringText ${JSON.stringify("a\nb")}))`);
    });

    it("interpolation", () => {
        assert.equal(
            tree('"#a#b#c#"'),
            `(StringLiteral ${Q} (Interpolation ${A}) (StringText b) (Interpolation ${C}))`,
        );
        assert.equal(
            tree('"#f("x")#"'),
            `(StringLiteral ${Q} (Interpolation (Call (Identifier f) (Argument (StringLiteral ${Q} (StringText x))))))`,
        );
        assert.equal(
            tree('"a #"b #c# d"# e"'),
            `(StringLiteral ${Q} (StringText ${JSON.stringify("a ")}) (Interpolation (StringLiteral ${Q} (StringText ${JSON.stringify("b ")}) (Interpolation ${C}) (StringText ${JSON.stringify(" d")}))) (StringText ${JSON.stringify(" e")}))`,
        );
        assert.equal(tree('"#a > b#"'), `(StringLiteral ${Q} (Interpolation ${bin("GT", A, B)}))`);
        assert.equal(
            tree('"# x = 5 #"'),
            `(StringLiteral ${Q} (Interpolation (Assignment ASSIGN (Identifier x) ${num("5")})))`,
        );
    });

    it("a member chain after a literal", () => {
        assert.equal(tree('"abc".len()'), `(Call (Member (StringLiteral ${Q} (StringText abc)) (Identifier len)))`);
        assert.equal(tree("3.5.round()"), `(Call (Member ${num("3.5")} (Identifier round)))`);
        assert.equal(tree("true.toString()"), "(Call (Member (BooleanLiteral true) (Identifier toString)))");
    });

    it("booleans and null, in any case", () => {
        assert.equal(tree("true"), "(BooleanLiteral true)");
        assert.equal(tree("FALSE"), "(BooleanLiteral false)");
        assert.equal(tree("Null"), "(NullLiteral)");
        assert.equal(tree("trueish"), "(Identifier trueish)");
        assert.equal(tree("null.x"), "(Member (Identifier null) (Identifier x))");
        assert.equal(tree("null[1]"), `(Index (Identifier null) ${num("1")})`);
    });

    it("arrays", () => {
        assert.equal(tree("[]"), "(ArrayLiteral)");
        assert.equal(tree("[1, [2], {}]"), `(ArrayLiteral ${num("1")} (ArrayLiteral ${num("2")}) (StructLiteral))`);
        assert.equal(tree("[1, 2,]"), `(ArrayLiteral ${num("1")} ${num("2")})`);
    });

    it("ordered structs", () => {
        assert.equal(tree("[a:1]"), `(StructLiteral ordered (StructProperty : ${A} ${num("1")}))`);
        assert.equal(
            tree("[a = 1, b: 2,]"),
            `(StructLiteral ordered (StructProperty = ${A} ${num("1")}) (StructProperty : ${B} ${num("2")}))`,
        );
        assert.equal(tree("[:]"), "(StructLiteral ordered)");
        assert.equal(tree("[ = ]"), "(StructLiteral ordered)");
    });

    it("mixing named and positional elements is an error", () => {
        assert.equal(expr("[1, a: 2]").codes.length, 1);
        assert.equal(expr("[a: 1, 2]").codes.length, 1);
    });

    it("structs", () => {
        assert.equal(tree("{}"), "(StructLiteral)");
        assert.equal(
            tree("{a: 1, \"b\" = 2, 'c': 3,}"),
            `(StructLiteral (StructProperty : ${A} ${num("1")}) (StructProperty = (StringLiteral ${Q} (StringText b)) ${num("2")}) (StructProperty : (StringLiteral ' (StringText c)) ${num("3")}))`,
        );
        assert.equal(tree("{x}"), "(StructLiteral (StructProperty (Identifier x)))");
        assert.equal(
            tree("{x, y: 1}"),
            `(StructLiteral (StructProperty (Identifier x)) (StructProperty : (Identifier y) ${num("1")}))`,
        );
        assert.equal(
            tree("{a.b.c: 1}"),
            `(StructLiteral (StructProperty : (Member (Member ${A} ${B}) ${C}) ${num("1")}))`,
        );
        assert.equal(
            tree('{"#k#": v}'),
            `(StructLiteral (StructProperty : (StringLiteral ${Q} (Interpolation (Identifier k))) (Identifier v)))`,
        );
        assert.equal(
            tree("{java: 1, class: 2, new: 3, function: 4}").startsWith(
                "(StructLiteral (StructProperty : (Identifier java)",
            ),
            true,
        );
        assert.equal(tree('{a:1}.keyExists("a")').startsWith("(Call (Member (StructLiteral"), true);
    });

    it("a struct element without a key is an error unless it is a plain name", () => {
        assert.equal(expr("{f()}").codes.length, 1);
        assert.equal(expr("{1}").codes.length, 1);
    });

    it("whitespace and comments between elements", () => {
        assert.equal(tree("[\n  1, // one\n  2 /* two */\n]"), `(ArrayLiteral ${num("1")} ${num("2")})`);
    });
});

describe("expressions: calls, members and new", () => {
    it("named and positional arguments", () => {
        assert.equal(
            tree("f(a=1, b:2)"),
            `(Call (Identifier f) (Argument a = ${num("1")}) (Argument b : ${num("2")}))`,
        );
        assert.equal(tree("f()"), "(Call (Identifier f))");
        assert.equal(tree("f(x)"), `(Call (Identifier f) (Argument (Identifier x)))`);
        assert.equal(
            tree('f("my key" = v)'),
            `(Call (Identifier f) (Argument ${JSON.stringify('"my key"')} = (Identifier v)))`,
        );
        assert.equal(tree("f(a.b = v)"), `(Call (Identifier f) (Argument a.b = (Identifier v)))`);
        assert.equal(
            tree("f(x += 1)"),
            `(Call (Identifier f) (Argument (Assignment PLUS_ASSIGN (Identifier x) ${num("1")})))`,
        );
        assert.equal(tree("f(a ? b : c)"), `(Call (Identifier f) (Argument (Conditional ${A} ${B} ${C})))`);
        assert.equal(tree("len(#arr#)"), "(Call (Identifier len) (Argument (Identifier arr)))");
    });

    it("a trailing comma in arguments is an error", () => {
        assert.deepEqual(expr("f(1,)").codes, ["expected"]);
    });

    it("safe navigation", () => {
        assert.equal(tree("a?.b"), `(Member optional ${A} ${B})`);
        assert.equal(tree("a?.b?.c()"), `(Call (Member optional (Member optional ${A} ${B}) ${C}))`);
        assert.equal(tree("a ?. b"), `(Member optional ${A} ${B})`);
        assert.equal(
            tree('"x"?.len()'),
            `(Call (Member optional (StringLiteral ${Q} (StringText x)) (Identifier len)))`,
        );
    });

    it("a ? .5 : 1 is a ternary (Lucee rejects it)", () => {
        assert.equal(tree("a ? .5 : 1"), `(Conditional ${A} ${num(".5")} ${num("1")})`);
    });

    it("member names may be keywords or start with a digit", () => {
        assert.equal(tree("a.1"), `(Member ${A} (Identifier 1))`);
        assert.equal(tree("a.new.default"), `(Member (Member ${A} (Identifier new)) (Identifier default))`);
    });

    it("static access", () => {
        assert.equal(tree("Foo::bar"), "(StaticAccess (Identifier Foo) (Identifier bar))");
        assert.equal(
            tree("my.pkg.Util::helper(1)"),
            `(Call (StaticAccess (Member (Member (Identifier my) (Identifier pkg)) (Identifier Util)) (Identifier helper)) (Argument ${num("1")}))`,
        );
        assert.equal(tree("super::counter"), "(StaticAccess (Identifier super) (Identifier counter))");
        assert.equal(
            tree("Foo::cfg.key"),
            "(Member (StaticAccess (Identifier Foo) (Identifier cfg)) (Identifier key))",
        );
        assert.equal(tree('Foo::["x"]'), `(Index static (Identifier Foo) (StringLiteral ${Q} (StringText x)))`);
    });

    it("java: and cfml: prefixes before static access", () => {
        assert.equal(
            tree("java:java.lang.System::currentTimeMillis()"),
            "(Call (StaticAccess java (Member (Member (Identifier java) (Identifier lang)) (Identifier System)) (Identifier currentTimeMillis)))",
        );
        assert.equal(tree("cfc:a.B::V"), "(StaticAccess cfml (Member (Identifier a) (Identifier B)) (Identifier V))");
    });

    it("new", () => {
        assert.equal(tree("new Foo()"), "(New (Identifier Foo))");
        assert.equal(tree("new a.b.C()"), `(New (Member (Member ${A} ${B}) (Identifier C)))`);
        assert.equal(tree('new "a.b.C"()'), `(New (StringLiteral ${Q} (StringText a.b.C)))`);
        assert.equal(
            tree("new java:java.util.HashMap()"),
            "(New java (Member (Member (Identifier java) (Identifier util)) (Identifier HashMap)))",
        );
        assert.equal(tree("new cfc:a.B()"), `(New cfml (Member ${A} (Identifier B)))`);
        assert.equal(
            tree('new Foo(dsn = "main").init()'),
            `(Call (Member (New (Identifier Foo) (Argument dsn = (StringLiteral ${Q} (StringText main)))) (Identifier init)))`,
        );
        assert.equal(tree("NEW Foo\n()"), "(New (Identifier Foo))");
        assert.equal(tree("new(1)"), `(Call (Identifier new) (Argument ${num("1")}))`);
    });

    it("new without parentheses is the variable new", () => {
        const parsed = expr("new Foo");
        assert.equal(parsed.tree, "(Identifier new)");
        assert.equal(parsed.pos, 3);
    });

    it("an inline component hands off to the component parser", () => {
        const parsed = expr("new component { }");
        assert.equal(parsed.pos, 17);
        assert.ok(parsed.tree.startsWith("(New (Identifier component) (ComponentDeclaration"), parsed.tree);
    });

    it("immediate calls", () => {
        assert.equal(tree("f()(2)"), `(Call (Call (Identifier f)) (Argument ${num("2")}))`);
        assert.equal(tree("(fn)(1)"), `(Call (Paren (Identifier fn)) (Argument ${num("1")}))`);
        assert.equal(
            tree("getHandler()(evt).x"),
            "(Member (Call (Call (Identifier getHandler)) (Argument (Identifier evt))) (Identifier x))",
        );
    });

    it("1 + f()(2) is 1 + (f()(2)) (Lucee: (1 + f())(2))", () => {
        assert.equal(tree("1 + f()(2)"), bin("PLUS", num("1"), `(Call (Call (Identifier f)) (Argument ${num("2")}))`));
    });

    it("function listeners", () => {
        assert.equal(tree("loadData() : done"), "(Call (Identifier loadData) (Identifier done))");
        assert.equal(
            tree("{a: f() : g}"),
            "(StructLiteral (StructProperty : (Identifier a) (Call (Identifier f) (Identifier g))))",
        );
        assert.equal(tree("c ? f() : g"), `(Conditional ${C} (Call (Identifier f)) (Identifier g))`);
        assert.equal(tree("new Query() : done"), "(New (Identifier Query) (Identifier done))");
    });

    it("var inside an expression declares a local variable (02 §4.3)", () => {
        assert.equal(
            tree("x = var y = 1"),
            "(Assignment ASSIGN (Identifier x) (VarExpression (Identifier y) (NumberLiteral 1)))",
        );
        assert.equal(tree("(var c = read())"), "(Paren (VarExpression (Identifier c) (Call (Identifier read))))");
        assert.equal(tree("x = var y"), "(Assignment ASSIGN (Identifier x) (VarExpression (Identifier y)))");
        assert.equal(tree("var + 1"), bin("PLUS", "(Identifier var)", num("1")));
    });

    it("calls a lambda with a block body when ( follows on its line", () => {
        assert.equal(
            tree("(x) => { return x; }(1)"),
            "(Call (ArrowFunction (Parameter (Identifier x)) (Block (Return (Identifier x)))) (Argument (NumberLiteral 1)))",
        );
    });

    it("with the colon stop, a : after a call ends the expression", () => {
        const parsed = expr("f() : g", { colon: true });
        assert.equal(parsed.tree, "(Call (Identifier f))");
        assert.equal(parsed.pos, 3);
    });
});

describe("expressions: functions", () => {
    it("arrow functions", () => {
        assert.equal(
            tree("x => x+1"),
            `(ArrowFunction (Parameter (Identifier x)) ${bin("PLUS", "(Identifier x)", num("1"))})`,
        );
        assert.equal(tree("() => 1"), `(ArrowFunction ${num("1")})`);
        assert.equal(tree("(a) => a"), `(ArrowFunction (Parameter ${A}) ${A})`);
        assert.equal(tree("x => return x"), "(ArrowFunction (Parameter (Identifier x)) (Identifier x))");
    });

    it("an arrow function with a block body", () => {
        const text = "(a, b) => { return a; }";
        const parsed = expr(text);
        assert.equal(parsed.pos, text.length);
        assert.ok(parsed.tree.startsWith(`(ArrowFunction (Parameter ${A}) (Parameter ${B}) (Block`), parsed.tree);
    });

    it("typed, required and default parameters", () => {
        assert.equal(
            tree('(numeric a, required string b = "x") => a'),
            `(ArrowFunction (Parameter (TypeName numeric) ${A}) (Parameter required (TypeName string) ${B} (StringLiteral ${Q} (StringText x))) ${A})`,
        );
    });

    it("an empty body", () => {
        const parsed = expr("() => ;");
        assert.equal(parsed.tree, "(ArrowFunction (Block))");
        assert.equal(parsed.pos, 6);
        assert.deepEqual(parsed.codes, []);
    });

    it("a , ends an arrow function in arguments", () => {
        assert.equal(
            tree("arr.map(x => x * 2, true)"),
            `(Call (Member (Identifier arr) (Identifier map)) (Argument (ArrowFunction (Parameter (Identifier x)) ${bin("MULTIPLY", "(Identifier x)", num("2"))})) (Argument (BooleanLiteral true)))`,
        );
    });

    it("parentheses without => are not an arrow function", () => {
        assert.equal(tree("(a)"), `(Paren ${A})`);
        assert.equal(tree("(a + b) * c"), bin("MULTIPLY", `(Paren ${bin("PLUS", A, B)})`, C));
    });

    it("a closure hands off to the function parser", () => {
        assert.ok(expr("function(a) {}").tree.includes("(FunctionExpression"));
        assert.ok(expr("FUNCTION (a) {}").tree.includes("(FunctionExpression"));
    });

    it("function without ( is a variable", () => {
        assert.equal(tree("function"), "(Identifier function)");
    });
});

describe("expressions: newlines", () => {
    it("operators continue across lines", () => {
        assert.equal(tree("a\n-1"), bin("MINUS", A, num("1")));
        assert.equal(tree("a\r\n-1"), bin("MINUS", A, num("1")));
        assert.equal(tree("a\nand\nb"), bin("AND", A, B));
        assert.equal(tree("a\n.b"), `(Member ${A} ${B})`);
        assert.equal(tree("a\n[1]"), `(Index ${A} ${num("1")})`);
    });

    it("a ( on a new line doesn't call the value before it", () => {
        const parsed = expr("f()\n(1)");
        assert.equal(parsed.tree, "(Call (Identifier f))");
        assert.equal(parsed.pos, 3);
        assert.equal(expr("(a)\n(1)").pos, 3);
    });

    it("a name followed by ( on the next line is a call, as in Lucee", () => {
        assert.equal(
            tree("y\n(z).run()"),
            "(Call (Member (Call (Identifier y) (Argument (Identifier z))) (Identifier run)))",
        );
    });

    it("the expression ends before a line break that nothing continues", () => {
        const parsed = expr("a + 1\nb = 2");
        assert.equal(parsed.tree, bin("PLUS", A, num("1")));
        assert.equal(parsed.pos, 5);
    });

    it("trailing whitespace and comments are left to the caller", () => {
        assert.equal(expr("a + 1  // x").pos, 5);
        assert.equal(expr("a /* x */").pos, 1);
    });
});

describe("expressions: stops", () => {
    it("tagEnd: > ends the expression", () => {
        const parsed = expr("a > b", { tagEnd: true });
        assert.equal(parsed.tree, A);
        assert.equal(parsed.pos, 1);
        assert.equal(expr("a >= b", { tagEnd: true }).pos, 1);
        assert.equal(tree("a < b", { tagEnd: true }), bin("LT", A, B));
        assert.equal(tree("a GT b", { tagEnd: true }), bin("GT", A, B));
    });

    it("tagEnd: > is an operator inside #…#, but not inside a string", () => {
        assert.equal(tree("#a > b#", { tagEnd: true }), bin("GT", A, B));
        assert.deepEqual(expr('"#a > b#"', { tagEnd: true }).codes, ["expected"]);
    });

    it("hashEnd: # ends the expression", () => {
        const parsed = expr("a + 1#", { hashEnd: true });
        assert.equal(parsed.tree, bin("PLUS", A, num("1")));
        assert.equal(parsed.pos, 5);
    });

    it("hashEnd: nested #…# inside brackets", () => {
        const parsed = expr("f(#x#)#", { hashEnd: true });
        assert.equal(parsed.tree, "(Call (Identifier f) (Argument (Identifier x)))");
        assert.equal(parsed.pos, 6);
    });

    it("/> and </ end an expression", () => {
        assert.equal(expr("a/>").pos, 1);
        assert.equal(expr("a </cfif>").pos, 1);
    });

    it("statement terminators are never consumed", () => {
        for (const text of ["a;", "a)", "a]", "a}", "a,"]) {
            assert.equal(expr(text).pos, 1, text);
        }
    });
});

describe("expressions: recovery", () => {
    it("a missing operand", () => {
        const parsed = expr("a +");
        assert.equal(parsed.tree, bin("PLUS", A, "(Missing expression)"));
        assert.deepEqual(parsed.codes, ["expected"]);
    });

    it("a missing right side of =", () => {
        const parsed = expr("x = ;");
        assert.equal(parsed.tree, "(Assignment ASSIGN (Identifier x) (Missing expression))");
        assert.equal(parsed.pos, 4);
        assert.deepEqual(parsed.codes, ["expected"]);
    });

    it("nothing at all", () => {
        const parsed = expr("");
        assert.equal(parsed.tree, "(Missing expression)");
        assert.deepEqual(parsed.codes, ["expected"]);
    });

    it("an unclosed call", () => {
        const parsed = expr("f(1, ");
        assert.equal(parsed.tree, `(Call (Identifier f) (Argument ${num("1")}))`);
        assert.deepEqual(parsed.codes, ["unclosed"]);
    });

    it("an unclosed call ends at the caller's ;", () => {
        const parsed = expr("f(1, y = 2; z = 3");
        assert.equal(parsed.pos, 10);
        assert.deepEqual(parsed.codes, ["unclosed"]);
    });

    it("unclosed brackets", () => {
        for (const text of ["(a + 1", "[1, 2", "{a: 1", "a[1", "f(a"]) {
            assert.deepEqual(expr(text).codes, ["unclosed"], text);
        }
    });

    it("an unclosed bracket stops at the tag end", () => {
        const parsed = expr("(a > b)", { tagEnd: true });
        assert.equal(parsed.pos, 2);
        assert.deepEqual(parsed.codes, ["unclosed"]);
    });

    it("a missing comma between arguments", () => {
        const parsed = expr("f(1 2)");
        assert.equal(parsed.tree, `(Call (Identifier f) (Argument ${num("1")}) (Argument ${num("2")}))`);
        assert.deepEqual(parsed.codes, ["expected"]);
    });

    it("junk inside brackets is skipped", () => {
        const parsed = expr("f(1 @ 2)");
        assert.equal(parsed.pos, 8);
        assert.equal(parsed.codes.length, 1);
    });

    it("an unclosed string", () => {
        const parsed = expr('"abc');
        assert.equal(parsed.tree, `(StringLiteral ${Q} (StringText abc))`);
        assert.deepEqual(parsed.codes, ["unclosed"]);
    });

    it("an unclosed string ends at the line break in script", () => {
        const parsed = expr("'abc\nx = 1");
        assert.equal(parsed.tree, "(StringLiteral ' (StringText abc))");
        assert.equal(parsed.pos, 4);
        assert.deepEqual(parsed.codes, ["unclosed"]);
    });

    it("an unclosed string runs to the end of the region in a tag attribute", () => {
        const parsed = expr("'abc\nx = 1", undefined, { inTagAttribute: true });
        assert.equal(parsed.pos, 10);
        assert.deepEqual(parsed.codes, ["unclosed"]);
    });

    it("a missing # in an interpolation", () => {
        assert.deepEqual(expr('"#a b"').codes, ["expected"]);
    });

    it("a ternary without :", () => {
        const parsed = expr("a ? b");
        assert.equal(parsed.tree, `(Conditional ${A} ${B} (Missing :))`);
        assert.deepEqual(parsed.codes, ["expected"]);
    });

    it("a missing member name", () => {
        const parsed = expr("a.");
        assert.equal(parsed.tree, `(Member ${A} (Missing "member name"))`);
        assert.deepEqual(parsed.codes, ["expected"]);
    });

    it("deep nesting reports tooDeep once and never overflows", () => {
        for (const [open, close] of [
            ["(", ")"],
            ["[", "]"],
            ["{a:", "}"],
            ["f(", ")"],
            ['"#', '#"'],
            ["!", ""],
            ["a=", ""],
        ]) {
            const text = `${open.repeat(10000)}1${close.repeat(10000)}`;
            const parsed = expr(text);
            assert.deepEqual(parsed.codes, ["tooDeep"], open);
        }
    });

    it("quote and hash soup takes linear time", () => {
        let seed = 1;
        const alphabet = "'#\"(a ";
        let text = "";
        for (let i = 0; i < 200000; i++) {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            text += alphabet[seed % alphabet.length];
        }
        const ctx = new ParserContext(text, OPTIONS);
        const started = Date.now();
        while (!ctx.eof) {
            const pos = ctx.pos;
            parseExpression(ctx);
            if (ctx.pos === pos) {
                ctx.recover(() => true, { atLeastOne: true });
            }
        }
        assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
        assert.equal(ctx.degraded, true, "this soup spends the prescan budget");
    });

    describe("when the prescan budget is spent", () => {
        function spent(text: string): { tree: string; codes: ErrorCode[]; pos: number; degraded: boolean } {
            const ctx = new ParserContext(text, OPTIONS);
            setPrescanBudgetForTesting(ctx, 0);
            const expression = parseExpression(ctx);
            return {
                tree: dump(expression),
                codes: ctx.errors.map((error) => error.code),
                pos: ctx.pos,
                degraded: ctx.degraded,
            };
        }

        it("a string closes only on its own line, and the parse is marked degraded", () => {
            const result = spent('"a\nb"');
            assert.equal(result.tree, `(StringLiteral ${Q} (StringText a))`);
            assert.deepEqual(result.codes, ["unclosed"]);
            assert.equal(result.degraded, true);
            assert.equal(
                spent('"a#b#c"').tree,
                `(StringLiteral ${Q} (StringText a) (Interpolation ${B}) (StringText c))`,
            );
        });

        it("(…) => is not an arrow function", () => {
            const result = spent("(a) => a");
            assert.equal(result.tree, `(Paren ${A})`);
            assert.equal(result.pos, 3);
            assert.equal(result.degraded, true);
        });

        it("x => is still an arrow function, and code without strings or parentheses isn't degraded", () => {
            const result = spent("x => x + 1");
            assert.equal(
                result.tree,
                `(ArrowFunction (Parameter (Identifier x)) ${bin("PLUS", "(Identifier x)", num("1"))})`,
            );
            assert.equal(result.degraded, false);
        });

        it("an ordinary parse is not degraded", () => {
            const ctx = new ParserContext('f("a\nb", (x) => x)', OPTIONS);
            parseExpression(ctx);
            assert.equal(ctx.degraded, false);
            assert.equal(parseText('x = "a"', "script").degraded, undefined);
        });
    });

    it("never throws on garbage", () => {
        const samples = [
            "@#$%",
            ")",
            "]]",
            "=",
            "?:",
            "::",
            "a..b",
            "f(,)",
            "{,}",
            "[,]",
            '"#',
            "'#a",
            "#",
            "new",
            "a?.",
            "a::",
        ];
        for (const text of samples) {
            expr(text);
        }
    });
});
