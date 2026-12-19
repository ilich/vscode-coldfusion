import * as fs from "fs/promises";
import * as path from "path";
import type { DocEntry, DocsFile } from "./docsFile";

const byName = (a: DocEntry, b: DocEntry) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The Lucee documentation from resources/docs/lucee.json, indexed for lookups by name. */
export class LuceeDocs {
    private readonly functions = new Map<string, DocEntry>();
    private readonly tags = new Map<string, DocEntry>();
    private readonly memberIndex = new Map<string, DocEntry[]>();
    private readonly sorted: DocEntry[];

    constructor(file: DocsFile) {
        for (const entry of file.functions) {
            this.functions.set(entry.name.toLowerCase(), entry);
            if (entry.member) {
                const key = entry.member.name.toLowerCase();
                const list = this.memberIndex.get(key) ?? [];
                list.push(entry);
                this.memberIndex.set(key, list);
            }
        }

        for (const list of this.memberIndex.values()) {
            list.sort(byName);
        }

        for (const entry of file.tags) {
            this.tags.set(entry.name.toLowerCase(), entry);
        }

        this.sorted = [...file.functions].sort(byName).concat([...file.tags].sort(byName));
    }

    /** Loads resources/docs/lucee.json. Undefined when it is missing or invalid. */
    static async load(): Promise<LuceeDocs | undefined> {
        try {
            const file = path.join(__dirname, "../../resources/docs/lucee.json");
            const json = JSON.parse(await fs.readFile(file, "utf8")) as Partial<DocsFile>;
            if (!Array.isArray(json.functions) || !Array.isArray(json.tags)) {
                return undefined;
            }

            return new LuceeDocs({ source: json.source, functions: json.functions, tags: json.tags });
        } catch {
            return undefined;
        }
    }

    function(name: string): DocEntry | undefined {
        return this.functions.get(name.toLowerCase());
    }

    /** `cfquery`, `CFQUERY` or `query`. */
    tag(name: string): DocEntry | undefined {
        const key = name.toLowerCase();
        return this.tags.get(key) ?? this.tags.get(`cf${key}`);
    }

    /** The functions whose member name is `name`, sorted by name. */
    members(name: string): DocEntry[] {
        return this.memberIndex.get(name.toLowerCase()) ?? [];
    }

    /** Functions, then tags, each sorted by name. */
    all(): DocEntry[] {
        return this.sorted;
    }
}
