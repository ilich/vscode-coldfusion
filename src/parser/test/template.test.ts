// Tests of the template and tag parser (docs/parser/lucee-behaviour/01-tags.md).
//
// Expressions are parsed by the interim stub until Task 4 lands, so the expressions here are
// identifiers, literals or `x = 1`. Where a test needs a richer expression (`a GT b`), it checks
// only the tag structure and where the expression lies.

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { DocsFile } from "../../docs/docsFile";
import { parse, tagTableFromDocs, walk, type Node, type ParseResult, type Tag, type TemplateFile } from "../index";
import { MAX_DEPTH, ParserContext, parseTemplate } from "../internal";
import { TEST_TAGS, checkInvariants, dump, parseText } from "./helpers";

/** The dumps of the root's body, one per node. */
function body(text: string): string[] {
    const result = parseText(text);
    return (result.root as TemplateFile).body.map((node) => dump(node, text));
}

/** Parses `text` and asserts that it has no errors. */
function clean(text: string): ParseResult {
    const result = parseText(text);
    assert.deepEqual(result.errors, [], `errors in ${JSON.stringify(text)}`);
    return result;
}

/** The dumps of the root's body of a text that must parse without errors. */
function cleanBody(text: string): string[] {
    const result = clean(text);
    return (result.root as TemplateFile).body.map((node) => dump(node, text));
}

function codes(result: ParseResult): string[] {
    return result.errors.map((error) => error.code);
}

/** Every tag in the tree, in source order. */
function tags(result: ParseResult): Tag[] {
    const found: Tag[] = [];
    walk(result.root, (node: Node) => {
        if (node.kind === "Tag") {
            found.push(node);
        }
    });
    return found;
}

function firstTag(result: ParseResult, name: string): Tag {
    const tag = tags(result).find((t) => t.name === name);
    assert.ok(tag, `no <${name}> in the tree`);
    return tag;
}

describe("template text", () => {
    it("interleaves text and tags", () => {
        assert.deepEqual(cleanBody('a<cfset x = 1>b\n<cfset y = "s">c'), [
            '(Text "a")',
            "(Tag cfset (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            '(Text "b\\n")',
            '(Tag cfset (Assignment ASSIGN (Identifier y) (StringLiteral "\\"" (StringText s))))',
            '(Text "c")',
        ]);
    });

    it("reads a `<` that doesn't start a tag as text", () => {
        assert.deepEqual(cleanBody("a < b <cf> <cf1> < cfset> <div class='x'></div> <p>"), [
            "(Text \"a < b <cf> <cf1> < cfset> <div class='x'></div> <p>\")",
        ]);
    });

    it("keeps HTML comments as text, and parses the tags inside them", () => {
        assert.deepEqual(cleanBody("<!-- <cfset x = 1> -->"), [
            '(Text "<!-- ")',
            "(Tag cfset (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            '(Text " -->")',
        ]);
    });

    it("reads nested CFML comments as one comment", () => {
        const text = "<!--- a <!--- b ---> c --->x<!---y--->";
        assert.deepEqual(cleanBody(text), [
            '(Comment "<!--- a <!--- b ---> c --->")',
            '(Text "x")',
            '(Comment "<!---y--->")',
        ]);
        assert.deepEqual(
            parseText(text).tokens.map((t) => t.kind),
            ["cfmlComment", "text", "cfmlComment"],
        );
    });

    it("reports an unclosed comment once", () => {
        const result = parseText("a<!--- b <!--- c ---> d");
        assert.deepEqual(codes(result), ["unclosed"]);
        assert.deepEqual(
            (result.root as TemplateFile).body.map((n) => n.kind),
            ["Text", "Comment"],
        );
    });

    it("leaves `#` alone outside cfoutput", () => {
        assert.deepEqual(cleanBody("#x# ## #"), ['(Text "#x# ## #")']);
    });
});

describe("hashes", () => {
    it("makes #x# live only inside cfoutput and cfquery", () => {
        const text =
            '#a#<cfoutput>#b#</cfoutput><cfquery name="q">SELECT #c#</cfquery><cfsavecontent variable="s">#d#</cfsavecontent>';
        assert.deepEqual(cleanBody(text), [
            '(Text "#a#")',
            "(Tag cfoutput (Output (Identifier b)) (EndTag cfoutput))",
            '(Tag cfquery (Attribute name (StringLiteral "\\"" (StringText q))) (Text "SELECT ") (Output (Identifier c)) (EndTag cfquery))',
            '(Tag cfsavecontent (Attribute variable (StringLiteral "\\"" (StringText s))) (Text "#d#") (EndTag cfsavecontent))',
        ]);
    });

    it("inherits live hashes into nested tags", () => {
        assert.deepEqual(cleanBody('<cfoutput><cfloop index="i">#i#</cfloop></cfoutput>'), [
            '(Tag cfoutput (Tag cfloop (Attribute index (StringLiteral "\\"" (StringText i))) (Output (Identifier i)) (EndTag cfloop)) (EndTag cfoutput))',
        ]);
    });

    it("allows a comment after a tag expression, before the >", () => {
        assert.deepEqual(cleanBody("<cfset x = f() /* note */ ><cfif a /* b */ ></cfif>"), [
            "(Tag cfset (Assignment ASSIGN (Identifier x) (Call (Identifier f))))",
            "(Tag cfif (Identifier a) (EndTag cfif))",
        ]);
    });

    it("allows whitespace and line breaks before the closing #", () => {
        assert.deepEqual(cleanBody("<cfoutput>#a #, #f(1)\n  #</cfoutput>"), [
            '(Tag cfoutput (Output (Identifier a)) (Text ", ") (Output (Call (Identifier f) (Argument (NumberLiteral 1)))) (EndTag cfoutput))',
        ]);
    });

    it("keeps `##` in the text where hashes are live", () => {
        assert.deepEqual(cleanBody("<cfoutput>a##b ###x#</cfoutput>"), [
            '(Tag cfoutput (Text "a##b ##") (Output (Identifier x)) (EndTag cfoutput))',
        ]);
    });

    it('turns hashes on in cffunction and cfcomponent only for output="true"', () => {
        assert.deepEqual(cleanBody('<cffunction name="f" output="true">#x#</cffunction>').length, 1);
        const on = clean('<cffunction name="f" output="true">#x#</cffunction>');
        assert.deepEqual(
            firstTag(on, "cffunction").body?.map((n) => n.kind),
            ["Output"],
        );
        for (const text of [
            '<cffunction name="f" output="false">#x#</cffunction>',
            '<cffunction name="f">#x#</cffunction>',
            "<cfcomponent>#x#</cfcomponent>",
        ]) {
            const off = clean(text);
            assert.deepEqual(
                (off.root as TemplateFile).body
                    .flatMap((n) => (n.kind === "Tag" ? (n.body ?? []) : []))
                    .map((n) => n.kind),
                ["Text"],
                text,
            );
        }
        const component = clean("<cfcomponent output=true>#x#</cfcomponent>");
        assert.deepEqual(
            firstTag(component, "cfcomponent").body?.map((n) => n.kind),
            ["Output"],
        );
    });

    it("reports a missing closing `#` once", () => {
        const result = parseText("<cfoutput>#x</cfoutput>");
        assert.deepEqual(codes(result), ["expected"]);
        assert.ok(firstTag(result, "cfoutput").endTag);
    });

    it("stops a #…# expression at `>`", () => {
        const text = "<cfoutput>#a > b#</cfoutput>";
        const result = parseText(text);
        const output = firstTag(result, "cfoutput").body?.[0];
        assert.equal(output?.kind, "Output");
        assert.ok(output.end <= text.indexOf(">", 11), "the output ends at or before `>`");
        assert.ok(result.errors.length > 0, "Lucee rejects `>` inside #…#");
    });
});

describe("tags", () => {
    it("parses cfset with an expression, closed with `>` or `/>`", () => {
        assert.deepEqual(cleanBody("<cfset x = 1><cfset x = 1 /><cfset x = 1/ ><cfset>"), [
            "(Tag cfset (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            "(Tag cfset selfClosing (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            "(Tag cfset selfClosing (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
            "(Tag cfset)",
        ]);
    });

    it("gives tag tokens: `<`, the name, attributes and `>`", () => {
        const text = '<cfhttp url="x"></cfhttp>';
        const result = clean(text);
        assert.deepEqual(
            result.tokens.map((t) => `${t.kind}:${text.slice(t.start, t.end)}`),
            [
                "tagOpen:<",
                "tagName:cfhttp",
                "whitespace: ",
                "attributeName:url",
                "operator:=",
                'stringQuote:"',
                "stringText:x",
                'stringQuote:"',
                "tagClose:>",
                "tagOpen:</",
                "tagName:cfhttp",
                "tagClose:>",
            ],
        );
        const tag = firstTag(result, "cfhttp");
        assert.deepEqual([tag.start, tag.nameStart, tag.nameEnd, tag.end], [0, 1, 7, text.length]);
        assert.deepEqual([tag.endTag?.start, tag.endTag?.nameStart, tag.endTag?.nameEnd], [16, 18, 24]);
    });

    it("puts cfelseif and cfelse in the body of cfif", () => {
        assert.deepEqual(cleanBody("<cfif a>1<cfelseif c>2<cfelse>3</cfif>"), [
            '(Tag cfif (Identifier a) (Text "1") (Tag cfelseif (Identifier c)) (Text "2") (Tag cfelse) (Text "3") (EndTag cfif))',
        ]);
    });

    it("parses <cfif a GT b> as one tag whose expression starts after the name", () => {
        // Task 7: with the real expression parser, assert no errors and the Binary GT.
        const text = "<cfif a GT b>x<cfelseif c>y<cfelse>z</cfif>";
        const result = parseText(text);
        const cfif = firstTag(result, "cfif");
        assert.ok(cfif.expression);
        assert.equal(cfif.expression.start, 6);
        assert.ok(cfif.expression.end <= 12);
        assert.deepEqual(
            cfif.body?.map((n) => (n.kind === "Tag" ? n.name : n.kind)),
            ["Text", "cfelseif", "Text", "cfelse", "Text"],
        );
        assert.equal(cfif.endTag?.name, "cfif");
        assert.equal(cfif.end, text.length);
    });

    it("closes <cfif a > b> at the first `>`", () => {
        assert.deepEqual(cleanBody("<cfif a > b>x</cfif>"), ['(Tag cfif (Identifier a) (Text " b>x") (EndTag cfif))']);
    });

    it("reads attributes of every kind", () => {
        const text =
            '<cfhttp url="a" method=\'get\' timeout=5 port=#p# throwOnError Result = "r#s#" q="x""y##"b="y" <!--- c ---> path=/a/b />';
        assert.deepEqual(cleanBody(text), [
            "(Tag cfhttp selfClosing " +
                '(Attribute url (StringLiteral "\\"" (StringText a))) ' +
                "(Attribute method (StringLiteral ' (StringText get))) " +
                "(Attribute timeout (UnquotedValue 5)) " +
                "(Attribute port (Identifier p)) " +
                "(Attribute throwOnError) " +
                '(Attribute Result (StringLiteral "\\"" (StringText r) (Interpolation (Identifier s)))) ' +
                '(Attribute q (StringLiteral "\\"" (StringText "x\\"y#"))) ' +
                '(Attribute b (StringLiteral "\\"" (StringText y))) ' +
                "(Attribute path (UnquotedValue /a/b)))",
        ]);
    });

    it("reads attributeCollection like any attribute", () => {
        const result = clean('<cfhttp attributeCollection="#args#"><cfhttp attributecollection=#args#/>');
        const [quoted, bare] = tags(result);
        assert.equal(quoted.attributes[0].name, "attributeCollection");
        assert.equal(quoted.attributes[0].value?.kind, "StringLiteral");
        assert.equal(bare.attributes[0].name, "attributecollection");
        assert.equal(bare.attributes[0].value?.kind, "Identifier");
    });

    it("reads an unquoted value as an expression when unquotedAttributeAsString is off", () => {
        const text = "<cfhttp timeout=x>";
        const result = parse(text, "template", { tags: TEST_TAGS, unquotedAttributeAsString: false });
        checkInvariants(result);
        assert.deepEqual(result.errors, []);
        assert.equal(dump(firstTag(result, "cfhttp")), "(Tag cfhttp implicitEnd (Attribute timeout (Identifier x)))");
    });

    it("reports an unquoted value with a quote or `#` in it", () => {
        const result = parseText("<cfhttp url=a'b timeout=5>");
        assert.deepEqual(codes(result), ["unexpected"]);
        assert.deepEqual(
            firstTag(result, "cfhttp").attributes.map((a) => a.name),
            ["url", "timeout"],
        );
    });

    it("skips junk in a start tag with one error and keeps the tag", () => {
        const result = parseText('<cfhttp url="x" & y="z">a</cfhttp>');
        assert.deepEqual(codes(result), ["unexpected"]);
        const tag = firstTag(result, "cfhttp");
        assert.deepEqual(
            tag.attributes.map((a) => a.name),
            ["url", "y"],
        );
        assert.ok(tag.endTag);
    });

    it("parses self-closing tags", () => {
        assert.deepEqual(cleanBody('<cfhttp url="x" /><cfoutput/>'), [
            '(Tag cfhttp selfClosing (Attribute url (StringLiteral "\\"" (StringText x))))',
            "(Tag cfoutput selfClosing)",
        ]);
    });

    it("normalises mixed-case tag names to lower case", () => {
        assert.deepEqual(cleanBody("<CFOUTPUT>#X#</CfOutput><CfSet Y = 1>"), [
            "(Tag cfoutput (Output (Identifier X)) (EndTag cfoutput))",
            "(Tag cfset (Assignment ASSIGN (Identifier Y) (NumberLiteral 1)))",
        ]);
    });

    it("reads expression tags with no expression", () => {
        assert.deepEqual(cleanBody('<cfloop index="i"><cfbreak><cfcontinue/></cfloop><cfreturn>'), [
            '(Tag cfloop (Attribute index (StringLiteral "\\"" (StringText i))) (Tag cfbreak) (Tag cfcontinue selfClosing) (EndTag cfloop))',
            "(Tag cfreturn)",
        ]);
    });

    it("reads cfwhile with a condition attribute or a bare expression", () => {
        assert.deepEqual(cleanBody('<cfwhile condition="x"></cfwhile><cfwhile x></cfwhile>'), [
            '(Tag cfwhile (Attribute condition (StringLiteral "\\"" (StringText x))) (EndTag cfwhile))',
            "(Tag cfwhile (Identifier x) (EndTag cfwhile))",
        ]);
        // Task 7: `<cfwhile i LT 10>` falls back to the expression with no errors.
        const result = parseText("<cfwhile i LT 10>a</cfwhile>");
        const tag = firstTag(result, "cfwhile");
        assert.equal(tag.expression?.start, 9);
        assert.deepEqual(tag.attributes, []);
        assert.ok(tag.endTag);
    });

    it("accepts a value without a name on tags with a default attribute", () => {
        const result = clean('<cflog true text="x">');
        const attributes = firstTag(result, "cflog").attributes;
        assert.deepEqual(
            attributes.map((a) => a.name),
            ["true", "text"],
        );
        const flush = clean('<cfflush "yes">');
        assert.deepEqual(
            firstTag(flush, "cfflush").attributes.map((a) => [a.name, a.implicit]),
            [["throwonerror", true]],
        );
    });

    it("parses a cfscript body as script", () => {
        // Task 7: assert the statements once the script parser lands.
        const text = "a<cfscript>x = 1;</CFSCRIPT>b";
        const result = clean(text);
        const tag = firstTag(result, "cfscript");
        assert.ok(tag.script, "the tag has a script body");
        assert.equal(tag.body, undefined);
        for (const statement of tag.script) {
            assert.ok(statement.start >= 11 && statement.end <= 17);
        }
        assert.equal(tag.endTag?.name, "cfscript");
        assert.deepEqual([tag.start, tag.end], [1, 28]);
        assert.deepEqual(
            (result.root as TemplateFile).body.map((n) => n.kind),
            ["Text", "Tag", "Text"],
        );
    });

    it("reports an unclosed cfscript", () => {
        const result = parseText("<cfscript>x = 1;");
        assert.deepEqual(codes(result), ["unclosed"]);
        assert.ok(firstTag(result, "cfscript").script);
    });

    it("reads unknown cf tags as generic tags with a free body", () => {
        assert.deepEqual(cleanBody('<cfxyz a="1">b</cfxyz><cfunknown x>c'), [
            '(Tag cfxyz (Attribute a (StringLiteral "\\"" (StringText 1))) (Text "b") (EndTag cfxyz))',
            "(Tag cfunknown implicitEnd (Attribute x))",
            '(Text "c")',
        ]);
    });

    it("parses cfprocessingdirective as a free-body tag", () => {
        assert.deepEqual(cleanBody('<cfprocessingdirective pageEncoding="utf-8"><cfset x = 1>'), [
            '(Tag cfprocessingdirective implicitEnd (Attribute pageEncoding (StringLiteral "\\"" (StringText utf-8))))',
            "(Tag cfset (Assignment ASSIGN (Identifier x) (NumberLiteral 1)))",
        ]);
        assert.equal(
            cleanBody('<cfprocessingdirective suppressWhiteSpace="true"> a </cfprocessingdirective>').length,
            1,
        );
    });

    it("gives a cftransaction with action inside another cftransaction no body", () => {
        const text = '<cftransaction><cftransaction action="commit"></cftransaction><cftransaction action="x">';
        const result = parseText(text);
        assert.deepEqual(codes(result), ["unclosed"], "only the last, outside any cftransaction, needs an end tag");
        const [outer, inner] = tags(result);
        assert.equal(inner.body, undefined);
        assert.equal(outer.endTag?.name, "cftransaction");
    });
});

describe("custom tags", () => {
    it("reads cf_ and cfx_ tags", () => {
        assert.deepEqual(cleanBody('<cf_widget a="1" flag>x</cf_widget><CF_Other/><cfx_thing a=1>y'), [
            '(Tag cf_widget (Attribute a (StringLiteral "\\"" (StringText 1))) (Attribute flag) (Text "x") (EndTag cf_widget))',
            "(Tag cf_other selfClosing)",
            "(Tag cfx_thing (Attribute a (UnquotedValue 1)))",
            '(Text "y")',
        ]);
    });

    it("reads prefix:name tags only after cfimport", () => {
        const text = '<ui:button/><cfimport prefix="ui" taglib="/tags"><UI:Button label="Save"/><ui:panel>x</ui:panel>';
        assert.deepEqual(cleanBody(text), [
            '(Text "<ui:button/>")',
            '(Tag cfimport (Attribute prefix (StringLiteral "\\"" (StringText ui))) (Attribute taglib (StringLiteral "\\"" (StringText /tags))))',
            '(Tag ui:button selfClosing (Attribute label (StringLiteral "\\"" (StringText Save))))',
            '(Tag ui:panel (Text "x") (EndTag ui:panel))',
        ]);
    });

    it("ignores a cfimport without a taglib", () => {
        assert.deepEqual(cleanBody('<cfimport path="a.b.*"><x:y>'), [
            '(Tag cfimport (Attribute path (StringLiteral "\\"" (StringText a.b.*))))',
            '(Text "<x:y>")',
        ]);
    });
});

describe("bodies", () => {
    it("reports a must-body tag with no end tag", () => {
        const result = parseText("<cfoutput>a<cfset x = 1>");
        assert.deepEqual(codes(result), ["unclosed"]);
        const tag = firstTag(result, "cfoutput");
        assert.deepEqual(
            tag.body?.map((n) => n.kind),
            ["Text", "Tag"],
        );
        assert.equal(tag.implicitEnd, false);
        assert.equal(tag.end, result.text.length);
    });

    it("closes a free-body tag implicitly at the end and makes its body siblings", () => {
        assert.deepEqual(cleanBody('<cfhttp url="x">a<cfset y = 1>'), [
            '(Tag cfhttp implicitEnd (Attribute url (StringLiteral "\\"" (StringText x))))',
            '(Text "a")',
            "(Tag cfset (Assignment ASSIGN (Identifier y) (NumberLiteral 1)))",
        ]);
        const result = clean('<cfhttp url="x">a');
        assert.equal(firstTag(result, "cfhttp").end, 16);
    });

    it("closes a free-body tag implicitly at the enclosing end tag", () => {
        assert.deepEqual(cleanBody('<cfif x><cfparam name="y" default="1">a</cfif>'), [
            "(Tag cfif (Identifier x) " +
                '(Tag cfparam implicitEnd (Attribute name (StringLiteral "\\"" (StringText y))) (Attribute default (StringLiteral "\\"" (StringText 1)))) ' +
                '(Text "a") (EndTag cfif))',
        ]);
    });

    it("keeps non-cf end tags as text in a body", () => {
        assert.deepEqual(cleanBody("<cfoutput><b>#x#</b></cfoutput>"), [
            '(Tag cfoutput (Text "<b>") (Output (Identifier x)) (Text "</b>") (EndTag cfoutput))',
        ]);
    });

    it("parses a tag-syntax component", () => {
        const text = [
            '<cfcomponent output="false" extends="Base">',
            '    <cfproperty name="p" type="string">',
            '    <cffunction name="hi" access="public" returntype="string">',
            '        <cfargument name="who" type="string" required="true">',
            "        <cfreturn who>",
            "    </cffunction>",
            "</cfcomponent>",
        ].join("\n");
        const result = clean(text);
        const root = result.root as TemplateFile;
        assert.deepEqual(
            root.body.map((n) => n.kind),
            ["Tag"],
        );
        const component = firstTag(result, "cfcomponent");
        assert.deepEqual(
            component.body?.filter((n) => n.kind === "Tag").map((n) => (n as Tag).name),
            ["cfproperty", "cffunction"],
        );
        const fn = firstTag(result, "cffunction");
        assert.deepEqual(
            fn.body?.filter((n) => n.kind === "Tag").map((n) => (n as Tag).name),
            ["cfargument", "cfreturn"],
        );
        assert.equal(dump(firstTag(result, "cfreturn")), "(Tag cfreturn (Identifier who))");
        assert.equal(component.end, text.length);
    });

    it("parses with the tag table of the Lucee docs", () => {
        const docsPath = path.join(__dirname, "..", "..", "..", "resources", "docs", "lucee.json");
        const docs = JSON.parse(fs.readFileSync(docsPath, "utf8")) as DocsFile;
        const text =
            '<cfoutput>#x#</cfoutput><cfscript>x = 1;</cfscript><cfif a>b<cfelse>c</cfif><cfquery name="q">#y#</cfquery><cfmail to="a">#z#</cfmail>';
        const result = parse(text, "template", { tags: tagTableFromDocs(docs) });
        checkInvariants(result);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(
            tags(result).map((t) => t.name),
            ["cfoutput", "cfscript", "cfif", "cfelse", "cfquery", "cfmail"],
        );
        assert.ok(firstTag(result, "cfscript").script);
        assert.equal(firstTag(result, "cfmail").body?.[0].kind, "Text");
    });
});

describe("parseTemplate", () => {
    it("stops at the region end, in text or between tags, and closes the open tags", () => {
        const text = 'a<cfoutput>#x#<cfhttp url="u">b```c';
        const ctx = new ParserContext(text, { tags: TEST_TAGS, unquotedAttributeAsString: true });
        const nodes = ctx.withEnd(text.indexOf("```"), () => parseTemplate(ctx));
        assert.equal(ctx.pos, text.indexOf("```"));
        assert.deepEqual(
            nodes.map((n) => dump(n, text)),
            [
                '(Text "a")',
                '(Tag cfoutput (Output (Identifier x)) (Tag cfhttp implicitEnd (Attribute url (StringLiteral "\\"" (StringText u)))) (Text "b"))',
            ],
        );
        assert.deepEqual(
            ctx.errors.map((e) => e.code),
            ["unclosed"],
        );
    });

    /** Parses `text` as a tag island would: in a region that ends at three backticks. */
    function island(text: string): { ctx: ParserContext; nodes: string[] } {
        const ctx = new ParserContext(text, { tags: TEST_TAGS, unquotedAttributeAsString: true });
        const nodes = ctx.withEnd(text.indexOf("```"), () => parseTemplate(ctx)).map((n) => dump(n, text));
        return { ctx, nodes };
    }

    it("doesn't read past the region end inside a tag, a string or a body", () => {
        for (const text of [
            '<cfset x = "```; y = "a";',
            '<cfhttp url="x```" method="get">',
            "<cfhttp url=x```>",
            "<cfoutput```</cfoutput>",
            "<cfoutput>#x```#</cfoutput>",
            "<!--- a ```--->",
            "<cfscript>x = 1;```</cfscript>",
            '<cfoutput><cfhttp url="a">```</cfoutput>',
        ]) {
            const { ctx } = island(text);
            assert.equal(ctx.pos, text.indexOf("```"), text);
            assert.ok(ctx.errors.length <= 1, `${text}: ${JSON.stringify(ctx.errors)}`);
            for (const token of ctx.tokens) {
                assert.ok(token.end <= text.indexOf("```"), `${text}: a token crosses the backticks`);
            }
        }
    });

    it("stops skipping junk in a start tag at the region end", () => {
        // Two errors: the junk, then the start tag that isn't closed. Task 7: with the real
        // expression parser, `<cfif a GT` gives one.
        for (const text of ["<cfhttp & ```>", "<cfif a GT ```>"]) {
            const { ctx } = island(text);
            assert.equal(ctx.pos, text.indexOf("```"), text);
        }
    });

    it("reports a tag left unclosed right before the region end once", () => {
        const { ctx, nodes } = island('<cfoutput><cfset x = 1>```"');
        assert.deepEqual(
            ctx.errors.map((e) => e.code),
            ["unclosed"],
        );
        assert.deepEqual(nodes, ["(Tag cfoutput (Tag cfset (Assignment ASSIGN (Identifier x) (NumberLiteral 1))))"]);
        assert.equal(ctx.end, 27, "the region's end is restored");
    });
});

describe("template recovery", () => {
    it("closes the tags down to a mismatched end tag and reports the unclosed one", () => {
        const text = "<cfif a><cfoutput></cfif>x";
        const result = parseText(text);
        assert.deepEqual(codes(result), ["mismatchedEndTag"]);
        assert.equal(result.errors[0].start, 8, "the error is on <cfoutput>");
        assert.deepEqual(body(text), ["(Tag cfif (Identifier a) (Tag cfoutput) (EndTag cfif))", '(Text "x")']);
    });

    it("reports only the innermost unclosed tag down to the match, once", () => {
        const result = parseText('<cfif a>\n<cfoutput>\n<cfloop index="i">\n</cfif>');
        assert.deepEqual(codes(result), ["mismatchedEndTag"]);
        assert.equal(result.errors[0].start, 20, "the error is on <cfloop>");
        assert.ok(firstTag(result, "cfif").endTag);
        // 400 tags left open by one end tag still give one error.
        const many = parseText(`<cfif a>${"\n<cfoutput>".repeat(400)}\n</cfif>`);
        assert.deepEqual(codes(many), ["mismatchedEndTag"]);
    });

    it("reports only the innermost tag without an end tag at the end of the file", () => {
        const result = parseText("<cfif a>\n<cfoutput>\n<cfloop>\nx");
        assert.deepEqual(codes(result), ["unclosed"]);
        assert.equal(result.errors[0].start, 20, "the error is on <cfloop>");
    });

    it("reads an end tag with no open tag as text, with a strayEndTag error", () => {
        const text = "a</cfloop>b";
        const result = parseText(text);
        assert.deepEqual(codes(result), ["strayEndTag"]);
        assert.deepEqual(body(text), ['(Text "a</cfloop>b")']);
    });

    it("reports a stray end tag inside a body and keeps the body open", () => {
        const result = parseText("<cfoutput></cfif>x</cfoutput>");
        assert.deepEqual(codes(result), ["strayEndTag"]);
        assert.ok(firstTag(result, "cfoutput").endTag);
    });

    it("gives one error for an unclosed start tag at the end", () => {
        for (const text of ["<cfset x = ", "<cfset x = 1", '<cfhttp url="x"', "<cfoutput", "<cfif x"]) {
            const result = parseText(text);
            assert.equal(result.errors.length, 1, `${JSON.stringify(text)}: ${JSON.stringify(result.errors)}`);
        }
    });

    it("ends an unclosed start tag at the next tag", () => {
        const text = '<cfhttp url="x"\n<cfset y = 1>';
        const result = parseText(text);
        assert.deepEqual(codes(result), ["unclosed"]);
        assert.ok(firstTag(result, "cfset"));
    });

    it("gives one error for a start tag cut off by the next tag", () => {
        const result = parseText("<cfif <cfset x = 1>");
        assert.deepEqual(codes(result), ["unclosed"]);
        assert.ok(firstTag(result, "cfset"));
    });

    it("ends an attribute string that can't close at the end of its line", () => {
        const text = '<cfoutput x="abc\n<cfset y = 1></cfoutput>';
        const result = parseText(text);
        assert.deepEqual(codes(result), ["unclosed"]);
        assert.deepEqual(body(text), [
            '(Tag cfoutput (Attribute x (StringLiteral "\\"" (StringText abc))) ' +
                "(Tag cfset (Assignment ASSIGN (Identifier y) (NumberLiteral 1))) (EndTag cfoutput))",
        ]);
        // A string that a later quote closes may span lines.
        assert.deepEqual(codes(parseText('<cfhttp url="a\nb">"')), []);
    });

    it("doesn't close a tag with whitespace after `<` or `</`, as Lucee", () => {
        for (const text of ["<cfif x>a< /cfif>", "<cfif x>a</ cfif>"]) {
            assert.deepEqual(codes(parseText(text)), ["unclosed"], text);
        }
        // Inside cfscript, `</` is script: Lucee reports "invalid construct" there, then the body is unclosed.
        // Errors are shown by position.
        assert.deepEqual(codes(parseText("<cfscript>x = 1;\n</ cfscript>")), ["unclosed", "unexpected"]);
        // One error per line: the first by position shows.
        assert.deepEqual(codes(parseText("<cfscript>x = 1;</ cfscript>")), ["unclosed"]);
    });

    it("reports an end tag that isn't closed", () => {
        const result = parseText("<cfoutput>x</cfoutput");
        assert.equal(result.errors.length, 1);
        assert.ok(firstTag(result, "cfoutput").endTag);
    });

    it("never nests deeper than the depth limit", () => {
        const depth = 10_000;
        const text = "<cfif x>".repeat(depth) + "</cfif>".repeat(depth);
        const result = parseText(text);
        assert.deepEqual(codes(result), ["tooDeep"]);
        let maxDepth = 0;
        const depths = new Map<Node, number>();
        walk(result.root, (node, parent) => {
            const d = parent ? (depths.get(parent) ?? 0) + 1 : 0;
            depths.set(node, d);
            maxDepth = Math.max(maxDepth, d);
        });
        assert.ok(maxDepth <= MAX_DEPTH + 2);
    });
});
