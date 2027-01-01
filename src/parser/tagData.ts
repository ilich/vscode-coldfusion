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
 * The tag table of the docs. A tag with `tagSyntax` (a core tag) uses it; any other tag gets
 * `{ bodyContent }` from the docs body rule: none → "empty", optional → "free", required →
 * "must". A tag without a body rule gets "free", as Lucee treats a missing body-content.
 */
export function tagTableFromDocs(docs: DocsFile): TagSyntaxTable {
    const table = new Map<string, TagSyntax>();
    for (const entry of docs.tags) {
        const syntax = entry.tagSyntax ?? { bodyContent: entry.body ? BODY_CONTENT[entry.body] : "free" };
        table.set(entry.name.toLowerCase(), syntax);
    }
    return table;
}
