// The shape of resources/docs/lucee.json, generated from the Lucee docs by scripts/sync-lucee-docs.mts.

export interface DocParam {
    name: string;
    type: string;
    required: boolean;
    /** Omitted when the export has none (empty string or boolean false). Zero and "false" are kept as text. */
    default?: string;
    /** From the comma-separated `aliases`, trimmed, empty entries dropped. Omitted when none. */
    aliases?: string[];
    description?: string;
    /** `minimum_version`, omitted when empty. */
    since?: string;
    /** The description's sentence saying the parameter is deprecated. Omitted when it isn't. */
    deprecated?: string;
    /** The version named in that sentence ("deprecated since Lucee 7.1.3"), when there is one. */
    deprecatedSince?: string;
}

export interface DocEntry {
    /** Functions: functionName() camelCase. Tags: lower-case with the cf prefix, e.g. "cfquery". */
    name: string;
    syntax: string;
    description: string;
    /** Functions only, omitted when missing. */
    returns?: string;
    params: DocParam[];
    /** From `member_details`, functions only. */
    member?: { name: string; type: string };
    /** `engines.lucee.minimum_version`, omitted when empty. */
    since?: string;
    /** The description's sentence saying the function or tag is deprecated. Omitted when it isn't. */
    deprecated?: string;
    /** The version named in that sentence, when there is one. */
    deprecatedSince?: string;
    /** `engines.lucee.docs`. Entries without it are skipped. */
    url: string;
    /** Tags only. */
    body?: "required" | "optional" | "none";
}

export interface DocsFile {
    /** describeSource() of the export, e.g. "lucee-docs-json.zip of …, SHA-1 fab5c15a"; omitted when unknown. */
    source?: string;
    functions: DocEntry[];
    tags: DocEntry[];
}
