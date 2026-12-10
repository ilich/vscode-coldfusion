/** `.cfm`, `.cfml` and `.cfc` files: tag markup, CFScript, or both. */
export const CFML_LANGUAGE_ID = "cfml";

/** `.cfs` files (Lucee 6+): script-only templates, with no tags. */
export const CFSCRIPT_LANGUAGE_ID = "cfscript";

/** Every language the extension's editor features work in. */
export const CFML_LANGUAGES = [CFML_LANGUAGE_ID, CFSCRIPT_LANGUAGE_ID];
