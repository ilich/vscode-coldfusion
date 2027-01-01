// The tag facts the parser needs, taken from the Lucee docs (resources/docs/lucee.json).

import type { DocEntry, DocsFile, TagSyntax } from "../docs/docsFile";

export type { TagSyntax };

/** Tag facts by lower-case tag name with its prefix, e.g. "cfhttp". */
export type TagSyntaxTable = ReadonlyMap<string, TagSyntax>;

const BODY_CONTENT: Record<NonNullable<DocEntry["body"]>, TagSyntax["bodyContent"]> = {
    none: "empty",
    optional: "free",
    required: "must",
};

/**
 * Core tags that Lucee's core-base.tld marks hidden, so the docs don't list them, with the facts
 * the TLD gives them (the commit in `LUCEE_TLD_URL` of scripts/download-lucee-docs.mts). Lucee
 * compiles them like any other core tag, so `admin action="getMappings" …;` is a tag in script.
 * The docs win when they describe one of these tags.
 */
export const HIDDEN_CORE_TAGS: TagSyntaxTable = new Map<string, TagSyntax>([
    ["cfadmin", { bodyContent: "empty", script: "multiple" }],
    ["cfluceeai", { bodyContent: "must", script: "multiple" }],
    ["cfluceeaiinquiry", { bodyContent: "empty", script: "multiple" }],
    ["cfluceeconfiguration", { bodyContent: "must" }],
    ["cfformclassic", { bodyContent: "must" }],
    ["cfinputclassic", { bodyContent: "empty" }],
    ["cfselectclassic", { bodyContent: "must" }],
]);

/**
 * The tag table of the docs, with `HIDDEN_CORE_TAGS`. A tag with `tagSyntax` (a core tag) uses it; any other tag gets
 * `{ bodyContent }` from the docs body rule: none → "empty", optional → "free", required →
 * "must". A tag without a body rule gets "free", as Lucee treats a missing body-content.
 */
export function tagTableFromDocs(docs: DocsFile): TagSyntaxTable {
    const table = new Map<string, TagSyntax>(HIDDEN_CORE_TAGS);
    for (const entry of docs.tags) {
        const syntax = entry.tagSyntax ?? { bodyContent: entry.body ? BODY_CONTENT[entry.body] : "free" };
        table.set(entry.name.toLowerCase(), syntax);
    }
    return table;
}
