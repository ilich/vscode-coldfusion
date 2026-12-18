import * as assert from "assert";
import { type DocSymbol, definedFunctions, resolveSymbol } from "../docs/cfmlSymbols";

/** Resolves the symbol at `|` in `source`, with the `|` removed. */
function at(source: string, scriptOnly = false): DocSymbol | undefined {
    const offset = source.indexOf("|");
    assert.ok(offset >= 0, `no | in ${source}`);
    return resolveSymbol(source.slice(0, offset) + source.slice(offset + 1), offset, scriptOnly);
}

/** The symbol without its bounds. */
function shape(symbol: DocSymbol | undefined): object | undefined {
    if (!symbol) {
        return undefined;
    }
    const { start: _start, end: _end, ...rest } = symbol;
    return rest;
}

const fn = (name: string) => ({ kind: "function", name });
const member = (name: string) => ({ kind: "member", name });
const tag = (name: string) => ({ kind: "tag", name });
const attribute = (tagName: string, name: string) => ({ kind: "attribute", tag: tagName, name });

suite("CFML symbols", () => {
    test("function in cfset, with the identifier's bounds", () => {
        const text = "<cfset n = arrayLen(items)>";
        assert.deepStrictEqual(at("<cfset n = array|Len(items)>"), {
            kind: "function",
            name: "arrayLen",
            start: text.indexOf("arrayLen"),
            end: text.indexOf("arrayLen") + "arrayLen".length,
        });
    });

    const rows: [string, string, boolean, object | undefined][] = [
        ["function in cfif", "<cfif len|(x) gt 0>", false, fn("len")],
        ["function in cfoutput #…#", "<cfoutput>#dateF|ormat(now())#</cfoutput>", false, fn("dateFormat")],
        ["function in attribute #…#", '<cfloop array="#arrayN|ew(1)#" item="i">', false, fn("arrayNew")],
        [
            "SQL function in cfquery",
            '<cfquery name="q">SELECT ma|x(id) FROM t WHERE x = #val(y)#</cfquery>',
            false,
            undefined,
        ],
        [
            "#…# function in cfquery",
            '<cfquery name="q">SELECT max(id) FROM t WHERE x = #val|(y)#</cfquery>',
            false,
            fn("val"),
        ],
        ["HTML text", "<p>max|(a, b)</p>", false, undefined],
        ["JavaScript in cfoutput", "<cfoutput><script>Math.ma|x(1)</script></cfoutput>", false, undefined],
        ["member in cfscript", "<cfscript>items.app|end(x);</cfscript>", false, member("append")],
        ["member with spaces in script", "items . app|end(x);", true, member("append")],
        ["string in script", 'x = "array|Len(a)";', true, undefined],
        ["#…# in script string", 'x = "#array|Len(a)#";', true, fn("arrayLen")],
        ["line comment", "// array|Len(a)", true, undefined],
        ["CFML comment", "<!--- array|Len(a) --->", false, undefined],
        ["nested CFML comment", "<!--- a <!--- b ---> array|Len(a) --->", false, undefined],
        ["markup tag name", '<cfque|ry name="q">', false, tag("cfquery")],
        ["markup closing tag name", "</cfque|ry>", false, tag("cfquery")],
        ["markup attribute", '<cfquery data|source="x">', false, attribute("cfquery", "datasource")],
        ["script tag with body", 'que|ry name="q" { }', true, tag("cfquery")],
        ["script tag attribute", 'query name="q" data|source="x";', true, attribute("cfquery", "datasource")],
        ["script tag with a bare value", 'thr|ow "msg";', true, tag("cfthrow")],
        ["script call of a tag-named function", 'thr|ow(message="x");', true, fn("throw")],
        ["script component", 'compo|nent extends="base" {', true, tag("cfcomponent")],
        ["break keyword", "brea|k;", true, undefined],
        ["return keyword", "retu|rn;", true, undefined],
        ["else keyword", "els|e {", true, undefined],
        ["assignment target", "x| = 1;", true, undefined],
        ["# in cfoutput text", "<cfoutput>color: #fff; ##x# len|(a)</cfoutput>", false, undefined],
        ["unpaired # before text in cfoutput", "<cfoutput>color: #fff; max|(a)</cfoutput>", false, undefined],
        [
            "unpaired # in CSS in cfoutput",
            "<cfoutput><style>p{color:#fff}</style><p>Use max|(a) here</p> #x#</cfoutput>",
            false,
            undefined,
        ],
        ["# being typed in cfoutput", "<cfoutput>#len(\n<p>Use max|(a) here</p></cfoutput>", false, undefined],
        ["unclosed call at end of text", "<cfset x = arrayLen|(", false, fn("arrayLen")],
        ["unterminated string", 'x = "unterminated; arr|ayLen(a)', true, undefined],
        ["unterminated CFML comment", "<!--- open arrayLen(a) <cfset y = le|n(b)>", false, undefined],
    ];

    for (const [title, source, scriptOnly, expected] of rows) {
        test(`${title}: ${source}`, () => {
            assert.deepStrictEqual(shape(at(source, scriptOnly)), expected);
        });
    }

    test("definedFunctions finds script and tag functions", () => {
        const names = definedFunctions('component {\n    function append(x) {}\n}\n<cffunction name="Len">');
        assert.ok(names.has("append"));
        assert.ok(names.has("len"));
    });
});
