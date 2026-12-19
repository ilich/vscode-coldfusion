// Tokenizes CFML samples with the real grammar (syntaxes/cfml.tmLanguage) and the JavaScript
// and SQL grammars built into VS Code, then checks the scopes of individual tokens.
import * as assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { hasScope, type Token, token, tokenize, tokenizeCfs } from "./grammar-harness.mts";

function lines(...source: string[]): string {
    return source.join("\n");
}

describe("CFML grammar baseline", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                "<cfset x = 1>",
                "<cfscript>",
                "var total = arrayReduce(items, function(a, b) { return a + b; }, 0);",
                'if (x eq 1) { writeOutput("#x#"); }',
                "</cfscript>",
                '<div class="box">text</div>',
            ),
        );
    });

    test("colors CFML tag names", () => {
        assert.ok(hasScope(token(t, 0, "cfset"), "entity.name.tag.cfml"));
    });

    test("colors CFScript keywords and built-in functions", () => {
        assert.ok(hasScope(token(t, 2, "var"), "storage.type.cfml"));
        assert.ok(hasScope(token(t, 2, "arrayReduce"), "support.function.cfml"));
    });

    test("colors CFML operators and #expressions# in CFScript", () => {
        assert.ok(hasScope(token(t, 3, "eq"), "keyword.operator.decision.cfml"));
        assert.ok(hasScope(token(t, 3, "#"), "constant.character.hash.cfml"));
    });

    test("returns to markup after </cfscript>", () => {
        const div = token(t, 5, "div");
        assert.ok(hasScope(div, "entity.name.tag"));
        assert.ok(!hasScope(div, "source.cfml.script"));
    });
});

describe("<script> uses VS Code's JavaScript grammar", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                "<script>",
                "const total = items.reduce((a, b) => a + b, 0);",
                "class Cart { async load() { return `n=${total}`; } }",
                'function f() { if (x) { <cfif y>log("y");</cfif> } }',
                '$("#main").hide();',
                "</script>",
                "<p>after</p>",
                "<cfoutput>",
                "<script>",
                'var id = #url.id#; var t = `id=#url.id#`; var esc = "##";',
                "</script>",
                "</cfoutput>",
                "<p>end</p>",
            ),
        );
    });

    test("colors modern JavaScript", () => {
        assert.ok(hasScope(token(t, 1, "=>"), "storage.type.function.arrow.js"));
        assert.ok(hasScope(token(t, 2, "async"), "storage.modifier.async.js"));
        assert.ok(hasScope(token(t, 2, "n="), "string.template.js"));
    });

    test("colors CFML tags inside JavaScript at any depth", () => {
        assert.ok(hasScope(token(t, 3, "cfif", 0), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 3, "cfif", 1), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 3, "log"), "source.js"));
    });

    test("leaves # alone outside <cfoutput>, as in jQuery selectors", () => {
        assert.ok(t[4].every((tok) => !hasScope(tok, "constant.character.hash.cfml")));
        assert.ok(hasScope(token(t, 4, "hide"), "source.js"));
    });

    test("returns to markup after </script>", () => {
        const p = token(t, 6, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.js"));
    });

    test("colors #expressions# inside <cfoutput>, also in template literals", () => {
        assert.ok(hasScope(token(t, 9, "url", 0), "variable.language.scope.cfml"));
        assert.ok(hasScope(token(t, 9, "url", 1), "variable.language.scope.cfml"));
    });

    test("does not treat ## as the start of an expression", () => {
        assert.ok(t[9].every((tok) => !(tok.text === "##" && hasScope(tok, "constant.character.hash.cfml.start"))));
    });

    test("returns to markup after the block", () => {
        const p = token(t, 12, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.js"));
    });
});

describe("inline CFML blocks inside <script>", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                "<script>",
                "var x = <cfoutput>#a.b#</cfoutput>;",
                "f(<cfoutput>#a#</cfoutput>);",
                "var y = 2;",
                "</script>",
                "<p>after</p>",
            ),
        );
    });

    test("colors an inline <cfoutput> and its #expressions#", () => {
        assert.ok(hasScope(token(t, 1, "cfoutput", 0), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 1, "a"), "variable.other.struct.cfml"));
        assert.ok(hasScope(token(t, 1, "cfoutput", 1), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 2, "cfoutput", 0), "entity.name.tag.cfml"));
    });

    test("resumes JavaScript after an inline </cfoutput>", () => {
        assert.ok(hasScope(token(t, 3, "var"), "storage.type.js"));
        assert.ok(hasScope(token(t, 3, "2"), "constant.numeric.decimal.js"));
    });

    test("returns to markup after a block with inline <cfoutput>", () => {
        const p = token(t, 5, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.js"));
    });
});

describe("SQL uses VS Code's SQL grammar", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                '<cfquery name="q" datasource="ds">',
                `SELECT id FROM users WHERE id = <cfqueryparam value="#url.id#" cfsqltype="cf_sql_integer"> AND name = '#form.n#' -- total #x#`,
                "<cfif y>AND active = 1</cfif> AND tag = '##'",
                "</cfquery>",
                "<p>after</p>",
                "<cfscript>",
                `q = queryExecute("SELECT * FROM t WHERE n = '#x#' AND id = #y#");`,
                'r = "SELECT name FROM users";',
                "</cfscript>",
                "<cfscript>",
                `q = queryExecute("SELECT #fn('a')# FROM t"); z = 1;`,
                "</cfscript>",
            ),
        );
    });

    test("colors SQL keywords and CFML tags in <cfquery>", () => {
        assert.ok(hasScope(token(t, 1, "SELECT"), "keyword.other.DML.sql"));
        assert.ok(hasScope(token(t, 1, "cfqueryparam"), "entity.name.tag.cfml"));
    });

    test("closes CFML attribute strings that contain #expressions#", () => {
        const and = token(t, 1, "AND");
        assert.ok(hasScope(and, "keyword.other.DML.sql"));
        assert.ok(!hasScope(and, "string"));
    });

    test("colors #expressions# inside SQL strings", () => {
        const form = token(t, 1, "form");
        assert.ok(hasScope(form, "variable.language.scope.cfml"));
        assert.ok(hasScope(form, "string.quoted.single.sql"));
    });

    test("leaves # alone in SQL comments", () => {
        const comment = t[1].findIndex((tok) => tok.text === "--");
        assert.ok(comment > 0);
        assert.ok(t[1].slice(comment).every((tok) => hasScope(tok, "comment.line.double-dash.sql")));
        assert.ok(t[1].slice(comment).every((tok) => !hasScope(tok, "constant.character.hash.cfml")));
    });

    test("colors CFML tags between SQL clauses", () => {
        assert.ok(hasScope(token(t, 2, "cfif"), "entity.name.tag.cfml"));
        assert.ok(hasScope(token(t, 2, "active"), "source.sql"));
    });

    test("keeps ## in a SQL string as part of the string", () => {
        assert.ok(hasScope(token(t, 2, "##"), "string.quoted.single.sql"));
    });

    test("returns to markup after </cfquery>", () => {
        const p = token(t, 4, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.sql"));
    });

    test("colors SQL and #expressions# in queryExecute strings", () => {
        assert.ok(hasScope(token(t, 6, "SELECT"), "source.sql"));
        assert.ok(hasScope(token(t, 6, "SELECT"), "keyword.other.DML.sql"));
        assert.ok(hasScope(token(t, 6, "x"), "variable.other.readwrite.cfml"));
        assert.ok(hasScope(token(t, 6, "y"), "variable.other.readwrite.cfml"));
    });

    test("ends a queryExecute string at its closing quote", () => {
        const semicolon = token(t, 6, ";");
        assert.ok(hasScope(semicolon, "punctuation.terminator.statement.cfml"));
        assert.ok(!hasScope(semicolon, "source.sql"));
    });

    test("colors SQL in plain CFScript strings that start with a SQL keyword", () => {
        assert.ok(hasScope(token(t, 7, "SELECT"), "keyword.other.DML.sql"));
        assert.ok(hasScope(token(t, 7, "FROM"), "keyword.other.DML.sql"));
    });

    test("uses VS Code's SQL grammar, not the old embedded copy", () => {
        // VS Code's grammar knows `name` as a keyword; the old copy colored it as plain text.
        assert.ok(hasScope(token(t, 7, "name"), "keyword.other.sql"));
    });

    test("ends a SQL string whose #expression# contains a CFScript string", () => {
        assert.ok(hasScope(token(t, 10, "FROM"), "keyword.other.DML.sql"));
        const z = token(t, 10, "z");
        assert.ok(hasScope(z, "variable.other.readwrite.cfml"));
        assert.ok(!hasScope(z, "source.sql"));
    });
});

describe("numeric struct keys in dot notation (#43)", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines(
                "<cfscript>",
                's.2746 = "Monsterboard";',
                "x = 1.5 + s.27;",
                "</cfscript>",
                '<cfset s.2746 = "x">',
                "<cfoutput>#s.2746#</cfoutput>",
                "<p>after</p>",
            ),
        );
    });

    test("colors a numeric key as a property", () => {
        assert.ok(hasScope(token(t, 1, "2746"), "meta.property.cfml"));
        assert.ok(hasScope(token(t, 2, "27"), "meta.property.cfml"));
        assert.ok(hasScope(token(t, 4, "2746"), "meta.property.cfml"));
        assert.ok(hasScope(token(t, 5, "2746"), "meta.property.cfml"));
    });

    test("keeps the assigned string a string", () => {
        assert.ok(hasScope(token(t, 1, "Monsterboard"), "string.quoted.double.cfml"));
        assert.ok(hasScope(token(t, 1, ";"), "punctuation.terminator.statement.cfml"));
    });

    test("still colors decimals as numbers", () => {
        assert.ok(hasScope(token(t, 2, "1.5"), "constant.numeric.cfml"));
    });

    test("returns to markup afterwards", () => {
        const p = token(t, 6, "p");
        assert.ok(hasScope(p, "entity.name.tag"));
        assert.ok(!hasScope(p, "source.cfml.script"));
        assert.ok(!hasScope(p, "string.quoted.double.cfml"));
    });
});

describe("DocBox comments", () => {
    let t: Token[][];
    const inComment = (tk: Token) => tk.scopes.some((s) => s.startsWith("comment"));
    before(async () => {
        t = await tokenize(
            lines(
                "<cfscript>",
                "/**",
                " * Loads a <b>user</b>.",
                " *",
                " * @param id The user's id",
                " * @email Address to notify",
                " * @email.deprecated true",
                " * @return The user",
                " * @throws UserNotFound",
                " * @doc.type Struct<String,Array<User>>",
                " * @author Jane",
                " */",
                "function load(id, email) {}",
                "/** One-line description. */",
                "x = 1;",
                "/**/",
                "y = 2;",
                "</cfscript>",
            ),
        );
    });

    test("keeps HTML highlighting in descriptions", () => {
        assert.ok(hasScope(token(t, 2, "b"), "entity.name.tag"));
    });

    test("colors @param, its punctuation and the argument name", () => {
        assert.ok(hasScope(token(t, 4, "@"), "punctuation.definition.keyword.cfml"));
        assert.ok(hasScope(token(t, 4, "param"), "keyword.other.documentation.cfml"));
        assert.ok(hasScope(token(t, 4, "id"), "variable.parameter.cfml"));
    });

    test("an unknown @name is an argument name, and segments after a dot are keywords", () => {
        assert.ok(hasScope(token(t, 5, "email"), "variable.parameter.cfml"));
        assert.ok(hasScope(token(t, 6, "email"), "variable.parameter.cfml"));
        assert.ok(hasScope(token(t, 6, "deprecated"), "keyword.other.documentation.cfml"));
    });

    test("colors known block tags", () => {
        assert.ok(hasScope(token(t, 7, "return"), "keyword.other.documentation.cfml"));
        assert.ok(hasScope(token(t, 10, "author"), "keyword.other.documentation.cfml"));
    });

    test("colors the exception type after @throws", () => {
        assert.ok(hasScope(token(t, 8, "UserNotFound"), "entity.name.type.cfml"));
    });

    test("colors @doc.type and every type in a generic", () => {
        assert.ok(hasScope(token(t, 9, "doc"), "keyword.other.documentation.cfml"));
        assert.ok(hasScope(token(t, 9, "type"), "keyword.other.documentation.cfml"));
        for (const name of ["Struct", "String", "Array", "User"]) {
            assert.ok(hasScope(token(t, 9, name), "entity.name.type.cfml"), name);
        }
    });

    test("the comment ends at */ and the function after it is code", () => {
        assert.ok(!inComment(token(t, 12, "function")));
    });

    test("a one-line /** */ is a doc comment, and the code after it is not", () => {
        assert.ok(hasScope(token(t, 13, "/**"), "comment.block.documentation.cfml"));
        assert.ok(hasScope(token(t, 13, "One-line description."), "comment.block.documentation.cfml"));
        assert.ok(!inComment(token(t, 14, "x")));
    });

    test("an empty /**/ is a plain block comment", () => {
        const empty = t[15].find((tk) => tk.text.startsWith("/*"));
        assert.ok(empty && hasScope(empty, "comment.block.cfml"), JSON.stringify(t[15]));
        assert.ok(!t[15].some((tk) => hasScope(tk, "comment.block.documentation.cfml")));
        assert.ok(!inComment(token(t, 16, "y")));
    });
});

describe("DocBox comments: edge cases", () => {
    let t: Token[][];
    const inComment = (tk: Token) => tk.scopes.some((s) => s.startsWith("comment"));
    before(async () => {
        t = await tokenize(
            lines(
                "<cfscript>",
                "/*****************",
                " * Banner",
                " *****************/",
                "/** @return the sum */",
                "/** @param x true if a<b then */",
                "a = 3;",
                "/**",
                " * true if a<b",
                " */",
                "b = 4;",
                "</cfscript>",
            ),
        );
    });

    test("a banner comment of asterisks is a plain block comment", () => {
        assert.ok(!t[1].some((tk) => hasScope(tk, "comment.block.documentation.cfml")));
        assert.ok(hasScope(token(t, 2, "* Banner"), "comment.block.cfml"));
    });

    test("colors a tag in a one-line /** @tag */ comment", () => {
        assert.ok(hasScope(token(t, 4, "return"), "keyword.other.documentation.cfml"));
    });

    test("an unclosed < in a tag description doesn't swallow the end of the comment", () => {
        assert.ok(!inComment(token(t, 6, "a")));
        assert.ok(!t[6].some((tk) => tk.scopes.slice(2).some((s) => s.includes("html"))));
    });

    test("an unclosed < in a description line doesn't swallow the end of the comment", () => {
        assert.ok(!inComment(token(t, 10, "b")));
        assert.ok(!t[10].some((tk) => tk.scopes.slice(2).some((s) => s.includes("html"))));
    });
});

describe(".cfs script-only templates", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenizeCfs(
            lines(
                'writeOutput("Hello from a .cfs file!");',
                "var total = arrayReduce(items, function(a, b) { return a + b; }, 0);",
                'if (x eq 1) { writeOutput("#x#"); }',
                `q = queryExecute("SELECT * FROM t WHERE n = '#x#'");`,
                "/**",
                " * @param name Who to greet",
                " */",
                "function greet(name) { return 'Hi'; }",
                '<div class="box">',
            ),
        );
    });

    test("is CFScript from the first line, without component or <cfscript>", () => {
        const writeOutput = token(t, 0, "writeOutput");
        assert.ok(hasScope(writeOutput, "support.function.cfml"));
        assert.ok(!t[0].some((tk) => tk.scopes.some((s) => s.startsWith("text.html"))));
    });

    test("colors CFScript keywords, built-in functions and operators", () => {
        assert.ok(hasScope(token(t, 1, "var"), "storage.type.cfml"));
        assert.ok(hasScope(token(t, 1, "arrayReduce"), "support.function.cfml"));
        assert.ok(hasScope(token(t, 2, "eq"), "keyword.operator.decision.cfml"));
        assert.ok(hasScope(token(t, 2, "#"), "constant.character.hash.cfml"));
    });

    test("colors SQL and #expressions# inside SQL strings in queryExecute", () => {
        assert.ok(hasScope(token(t, 3, "SELECT"), "keyword.other.DML.sql"));
        const x = token(t, 3, "x");
        assert.ok(hasScope(x, "variable.other.readwrite.cfml"));
        assert.ok(hasScope(x, "string.quoted.single.sql"));
        assert.ok(hasScope(token(t, 3, ";"), "punctuation.terminator.statement.cfml"));
    });

    test("colors DocBox tags in doc comments", () => {
        assert.ok(hasScope(token(t, 5, "param"), "keyword.other.documentation.cfml"));
        assert.ok(hasScope(token(t, 5, "name"), "variable.parameter.cfml"));
        assert.ok(hasScope(token(t, 7, "function"), "storage.type.function.cfml"));
    });

    test("is scoped like a script component, so themes color both the same", () => {
        assert.ok(t.flat().every((tk) => hasScope(tk, "source.cfml.script")));
    });

    test("reads a tag as Lucee's tags-in-script syntax, not HTML markup", () => {
        assert.ok(hasScope(token(t, 8, "div"), "entity.name.tag.script.cfml"));
        assert.ok(!t[8].some((tk) => tk.scopes.some((s) => s.startsWith("text.html"))));
    });
});

describe("modern Lucee syntax", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenizeCfs(
            lines(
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
            ),
        );
    });

    test("colors static blocks and static members", () => {
        assert.ok(hasScope(token(t, 0, "static"), "keyword.control.static.cfml"));
        assert.ok(hasScope(token(t, 1, "static"), "storage.modifier.cfml"));
        assert.ok(hasScope(token(t, 1, "make"), "entity.name.function.cfml"));
    });

    test("colors final and abstract modifiers", () => {
        assert.ok(hasScope(token(t, 2, "final"), "storage.modifier.cfml"));
        assert.ok(hasScope(token(t, 2, "component"), "storage.type.class.cfml"));
        assert.ok(hasScope(token(t, 3, "abstract"), "storage.modifier.cfml"));
    });

    test("colors arrow functions", () => {
        assert.ok(hasScope(token(t, 4, "=>"), "storage.type.function.arrow.cfml"));
        assert.ok(hasScope(token(t, 4, "a"), "variable.parameter.function.cfml"));
    });

    test("colors closures, assigned and passed as arguments", () => {
        assert.ok(hasScope(token(t, 13, "function"), "storage.type.function.cfml"));
        assert.ok(hasScope(token(t, 13, "a"), "variable.parameter.function.cfml"));
        assert.ok(hasScope(token(t, 13, "return"), "keyword.control.flow.cfml"));
        assert.ok(hasScope(token(t, 14, "function"), "storage.type.function.cfml"));
        assert.ok(hasScope(token(t, 14, "x"), "variable.parameter.function.cfml"));
    });

    test("colors tags in script, nested too", () => {
        assert.ok(hasScope(token(t, 5, "http"), "entity.name.tag.script.cfml"));
        assert.ok(hasScope(token(t, 5, "url"), "entity.other.attribute-name.cfml"));
        assert.ok(hasScope(token(t, 5, "httpparam"), "entity.name.tag.script.cfml"));
    });

    test("colors an import path as a class name", () => {
        assert.ok(hasScope(token(t, 6, "import"), "keyword.control.import.cfml"));
        assert.ok(hasScope(token(t, 6, "java.util.HashMap"), "entity.name.class.cfml"));
        assert.ok(hasScope(token(t, 7, "org.lucee.cfml"), "entity.name.class.cfml"));
        assert.ok(hasScope(token(t, 7, "*"), "constant.other.cfml"));
    });

    test("colors the java: prefix in new and import", () => {
        assert.ok(hasScope(token(t, 8, "new"), "keyword.operator.new.cfml"));
        assert.ok(hasScope(token(t, 8, "java"), "support.type.java.cfml"));
        assert.ok(hasScope(token(t, 8, ":"), "punctuation.separator.java.cfml"));
        assert.ok(hasScope(token(t, 8, "java.util.HashMap"), "entity.name.class.cfml"));
        assert.ok(!t[8].some((tk) => hasScope(tk, "keyword.operator.ternary.cfml")));
        assert.ok(hasScope(token(t, 12, "java"), "support.type.java.cfml"));
        assert.ok(hasScope(token(t, 12, "java.io.File"), "entity.name.class.cfml"));
    });

    test("colors ?: as the Elvis operator", () => {
        assert.ok(hasScope(token(t, 9, "?:"), "keyword.operator.elvis.cfml"));
    });

    test("colors ?. as optional property access", () => {
        assert.ok(hasScope(token(t, 10, "?"), "punctuation.accessor.optional.cfml"));
        assert.ok(hasScope(token(t, 10, "name"), "meta.property.cfml"));
        assert.ok(!t[10].some((tk) => hasScope(tk, "keyword.operator.ternary.cfml")));
    });

    test("still reads ? before a decimal as the ternary operator", () => {
        assert.ok(hasScope(token(t, 11, "?"), "keyword.operator.ternary.cfml"));
        assert.ok(hasScope(token(t, 11, ":"), "keyword.operator.ternary.cfml"));
    });
});

describe("modern Lucee syntax in tag expressions", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenize(
            lines("<cfset v = a ?: b>", "<cfset n = user?.name>", "<cfset m = new java:java.util.HashMap()>"),
        );
    });

    test("colors ?: and ?. inside <cfset>", () => {
        assert.ok(hasScope(token(t, 0, "?:"), "keyword.operator.elvis.cfml"));
        assert.ok(hasScope(token(t, 1, "?"), "punctuation.accessor.optional.cfml"));
    });

    test("colors the java: prefix inside <cfset>", () => {
        assert.ok(hasScope(token(t, 2, "java"), "support.type.java.cfml"));
        assert.ok(hasScope(token(t, 2, "java.util.HashMap"), "entity.name.class.cfml"));
    });
});

describe("sub-components", () => {
    let t: Token[][];
    before(async () => {
        t = await tokenizeCfs(lines("component {}", 'component name="Sub" {', "    function hi() {}", "}"));
    });

    test("colors a second component in the same file like the first", () => {
        assert.ok(hasScope(token(t, 1, "component"), "storage.type.class.cfml"));
        assert.ok(hasScope(token(t, 1, "name"), "entity.other.attribute-name.cfml"));
        assert.ok(hasScope(token(t, 2, "hi"), "entity.name.function.cfml"));
    });
});
