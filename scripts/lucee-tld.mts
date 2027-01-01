// Reads the per-tag syntax facts a parser needs from Lucee's core-base.tld (the core tag library): whether a tag
// has a body, how it is written in CFScript and whether its attribute is one expression. The TLD is data, read
// with a small tolerant reader (no XML library).
import type { TagSyntax } from "../src/docs/docsFile.ts";

const BODY_CONTENT: Record<string, TagSyntax["bodyContent"]> = {
    empty: "empty",
    free: "free",
    must: "must",
    tagdependent: "tagdependent",
};

/** The text of the first `<name>…</name>` in `xml`, trimmed, or undefined. */
function field(xml: string, name: string): string | undefined {
    return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1].trim();
}

/**
 * The syntax facts of each `<tag>` in a TLD, keyed by the lower-case name with the cf prefix ("cfset").
 * Tags without a name are skipped. An unknown or missing body-content counts as "free".
 */
export function tldTagSyntax(xml: string): Map<string, TagSyntax> {
    const result = new Map<string, TagSyntax>();
    const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, "");
    for (const match of withoutComments.matchAll(/<tag>([\s\S]*?)<\/tag>/g)) {
        const tag = match[1];
        const name = field(tag, "name")?.toLowerCase();
        if (!name) {
            continue;
        }

        // Tag-level fields only: attributes have their own `name`, `type` and friends.
        const attributes = [...tag.matchAll(/<attribute>([\s\S]*?)<\/attribute>/g)].map((m) => m[1]);
        const head = tag
            .replace(/<attribute-groups>[\s\S]*?<\/attribute-groups>/g, "")
            .replace(/<attribute>[\s\S]*?<\/attribute>/g, "");

        const body = (field(head, "body-content") ?? field(head, "bodycontent") ?? "").toLowerCase();
        const syntax: TagSyntax = { bodyContent: BODY_CONTENT[body] ?? "free" };

        const scriptType = field(field(head, "script") ?? "", "type")?.toLowerCase();
        if (scriptType === "single" || scriptType === "multiple") {
            syntax.script = scriptType;
        }

        if (syntax.script === "single") {
            // The value fills the first attribute that the TLD allows in the single form.
            const single = attributes.find((attribute) =>
                /^(optional|required)$/i.test(field(attribute, "script-support") ?? ""),
            );
            const attribute = single && field(single, "name");
            if (attribute) {
                syntax.scriptAttribute = attribute;
            }
        }

        if (/Script/.test(field(head, "tdbt-class") ?? "")) {
            syntax.scriptBody = true;
        }

        if ((field(head, "attribute-type") ?? "").toLowerCase() === "noname") {
            syntax.expressionAttribute = true;
        }

        result.set(`cf${name}`, syntax);
    }

    return result;
}
