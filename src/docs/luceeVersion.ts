import { readServerJsonEngine, serverEngine } from "../lucee/serverJson";

/** `6.2`, `6.2.1`, `6.2.1+15`, `6.2.1.15` or `6.2.1-SNAPSHOT+15`. */
const VERSION = /^(\d+(?:\.\d+)+)(?:-[0-9A-Za-z.-]+?)?(?:\+(\d+))?$/;

/** The version's numbers, or undefined when it isn't a Lucee version number (`be`, `^6.2`, `6.x`). */
export function parseLuceeVersion(version: string): number[] | undefined {
    const match = VERSION.exec(version.trim());
    if (!match) {
        return undefined;
    }

    const numbers = match[1].split(".").map(Number);
    if (match[2] !== undefined) {
        numbers.push(Number(match[2]));
    }

    return numbers;
}

/** True when `target` is older than `since`, comparing only as many parts as `target` has. */
export function isOlder(target: string, since: string): boolean {
    const left = parseLuceeVersion(target);
    const right = parseLuceeVersion(since);
    if (!left || !right) {
        return false;
    }

    for (let i = 0; i < left.length; i++) {
        const other = right[i] ?? 0;
        if (left[i] !== other) {
            return left[i] < other;
        }
    }

    return false;
}

/** At most three parts: `7.0.2.94` becomes `7.0.2`. */
export function displayVersion(version: string): string {
    return version.split(".").slice(0, 3).join(".");
}

/** The Lucee version from server.json in `folderPath`, or undefined for the latest Lucee. */
export function targetLuceeVersion(folderPath: string | undefined): string | undefined {
    if (folderPath === undefined) {
        return undefined;
    }

    const found = readServerJsonEngine(folderPath);
    if (found.kind !== "found") {
        return undefined;
    }

    const engine = serverEngine(found.cfengine);
    if (engine.kind !== "lucee" || engine.version === undefined || !parseLuceeVersion(engine.version)) {
        return undefined;
    }

    return engine.version;
}
