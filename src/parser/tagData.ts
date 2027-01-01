// The tag facts the parser needs, taken from the Lucee docs (resources/docs/lucee.json).

import type { DocEntry, DocsFile } from "../docs/docsFile";

/**
 * From Lucee's core-base.tld. Only on tags defined there.
 *
 * Mirrors `TagSyntax` in src/docs/docsFile.ts (added there by the docs sync). Keep the two
 * identical until this file imports it from there.
 */
export interface TagSyntax {
    /** <body-content>: empty, free, must or tagdependent. */
    bodyContent: "empty" | "free" | "must" | "tagdependent";
    /** <script><type>: how the tag can be written in CFScript. Omitted when it can't. */
    script?: "single" | "multiple";
    /** For script "single": the attribute the single value fills, e.g. "template" for include. */
    scriptAttribute?: string;
    /** The body is CFScript (cfscript). */
    scriptBody?: boolean;
    /** The tag's attribute is one expression (cfset, cfif, cfreturn …), not name=value pairs. */
    expressionAttribute?: boolean;
}

/** Tag facts by lower-case tag name with its prefix, e.g. "cfhttp". */
export type TagSyntaxTable = ReadonlyMap<string, TagSyntax>;

const BODY_CONTENT: Record<NonNullable<DocEntry["body"]>, TagSyntax["bodyContent"]> = {
    none: "empty",
    optional: "free",
    required: "must",
};

/**
 * The tag table of the docs. A tag with `tagSyntax` (a core tag) uses it; any other tag gets
 * `{ bodyContent }` from the docs body rule: none → "empty", optional → "free", required →
 * "must". A tag without a body rule gets "free", as Lucee treats a missing body-content.
 */
export function tagTableFromDocs(docs: DocsFile): TagSyntaxTable {
    const table = new Map<string, TagSyntax>();
    for (const entry of docs.tags as readonly (DocEntry & { tagSyntax?: TagSyntax })[]) {
        const syntax = entry.tagSyntax ?? { bodyContent: entry.body ? BODY_CONTENT[entry.body] : "free" };
        table.set(entry.name.toLowerCase(), syntax);
    }
    return table;
}
