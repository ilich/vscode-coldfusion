import * as fs from "fs";
import * as path from "path";

/** ForgeBox's entry for the `lucee` engine, with every published version. */
export const LUCEE_ENTRY_URL = "https://www.forgebox.io/api/v1/entry/lucee";

/** What the folder's server.json says about the CF engine. */
export type ServerJsonEngine =
    | { kind: "none" }
    | { kind: "invalid"; error: string }
    /** `app.cfengine`, or undefined when server.json doesn't set it. */
    | { kind: "found"; cfengine: string | undefined };

/** Reads `app.cfengine` from `server.json` in `folderPath`. */
export function readServerJsonEngine(folderPath: string): ServerJsonEngine {
    const file = path.join(folderPath, "server.json");
    if (!fs.existsSync(file)) {
        return { kind: "none" };
    }

    let json: unknown;
    try {
        json = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        return { kind: "invalid", error: (error as Error).message };
    }

    if (typeof json !== "object" || json === null || Array.isArray(json)) {
        return { kind: "invalid", error: "it isn't a JSON object" };
    }

    const app = (json as { app?: unknown }).app;
    const cfengine = typeof app === "object" && app !== null ? (app as { cfengine?: unknown }).cfengine : undefined;
    return { kind: "found", cfengine: typeof cfengine === "string" && cfengine.trim() !== "" ? cfengine : undefined };
}

/** The engine set in server.json. */
export type ServerEngine =
    /** None: CommandBox would start its default engine. */
    | { kind: "none" }
    /** Lucee, with the version or range after `@` (undefined for plain `lucee`). */
    | { kind: "lucee"; version: string | undefined }
    /** Another engine, such as `adobe@2025` or `lucee-light`, or a URL or path. */
    | { kind: "other"; cfengine: string };

export function serverEngine(cfengine: string | undefined): ServerEngine {
    if (cfengine === undefined) {
        return { kind: "none" };
    }

    const at = cfengine.indexOf("@");
    const slug = (at === -1 ? cfengine : cfengine.slice(0, at)).trim().toLowerCase();
    if (slug !== "lucee") {
        return { kind: "other", cfengine };
    }

    const version = at === -1 ? "" : cfengine.slice(at + 1).trim();
    return { kind: "lucee", version: version === "" ? undefined : version };
}

interface ParsedVersion {
    numbers: [number, number, number];
    prerelease: string | undefined;
    build: number;
}

/** `8.0.0+310`, `8.0.0.310` (as CommandBox names install folders) or `8.0.1-SNAPSHOT+165`. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+?))?(?:[+.](\d+))?$/;

function parseVersion(version: string): ParsedVersion | undefined {
    const match = VERSION.exec(version);
    if (!match) {
        return undefined;
    }

    return {
        numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
        prerelease: match[4],
        build: match[5] === undefined ? 0 : Number(match[5]),
    };
}

/**
 * Negative when `a` is older than `b`, 0 when they are the same version, positive when newer.
 * Undefined when either isn't an exact version, for example the range `5.4`.
 */
export function compareVersions(a: string, b: string): number | undefined {
    const left = parseVersion(a);
    const right = parseVersion(b);
    if (!left || !right) {
        return undefined;
    }

    for (let i = 0; i < 3; i++) {
        if (left.numbers[i] !== right.numbers[i]) {
            return left.numbers[i] - right.numbers[i];
        }
    }

    // A prerelease comes before the release it leads up to.
    if (left.prerelease !== right.prerelease) {
        if (left.prerelease === undefined) {
            return 1;
        }

        if (right.prerelease === undefined) {
            return -1;
        }

        return left.prerelease.localeCompare(right.prerelease);
    }

    return left.build - right.build;
}

/** True for a release such as `8.0.0+310`; false for snapshots, alphas, betas and RCs (`8.0.1-SNAPSHOT+165`). */
export function isStableVersion(version: string): boolean {
    const parsed = parseVersion(version);
    return parsed !== undefined && parsed.prerelease === undefined;
}

/** The stable versions among ForgeBox's, newest first and without duplicates. */
export function stableVersions(versions: readonly string[]): string[] {
    return [...new Set(versions.filter(isStableVersion))].sort((a, b) => compareVersions(b, a) ?? 0);
}

/** Asks ForgeBox for the stable Lucee versions, newest first, such as `8.0.0+310`. */
export async function fetchLuceeVersions(signal?: AbortSignal): Promise<string[]> {
    const response = await fetch(LUCEE_ENTRY_URL, { signal, headers: { Accept: "application/json" } });
    if (!response.ok) {
        throw new Error(`ForgeBox answered ${response.status} ${response.statusText}`.trim());
    }

    const body = (await response.json()) as { data?: { versions?: unknown } };
    const listed = Array.isArray(body.data?.versions) ? (body.data.versions as unknown[]) : [];
    const versions = stableVersions(
        listed
            .map((entry) => (entry as { version?: unknown })?.version)
            .filter((v): v is string => typeof v === "string"),
    );
    if (versions.length === 0) {
        throw new Error("ForgeBox didn't return any Lucee versions");
    }

    return versions;
}
