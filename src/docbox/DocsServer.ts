import * as fs from "fs";
import * as http from "http";
import type { AddressInfo } from "net";
import * as path from "path";

/**
 * DocBox's HTML loads each class page with fetch(), which browsers block on file:// pages, so the
 * documentation is served over HTTP. This is a minimal static file server: GET and HEAD only, bound to
 * 127.0.0.1, serving nothing outside its folder.
 */

const CONTENT_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".uml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".eot": "application/vnd.ms-fontobject",
};

export function contentType(file: string): string {
    return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/**
 * The file a URL path names inside `root`, or undefined when it is outside `root` (`..`, an absolute
 * path, an encoded separator trick or a symbolic link pointing out) or doesn't exist. A folder means
 * its index.html.
 */
export function resolveFile(root: string, urlPath: string): string | undefined {
    let decoded: string;
    try {
        decoded = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
    } catch {
        return undefined;
    }

    if (decoded.includes("\0")) {
        return undefined;
    }

    let realRoot: string;
    let file: string;
    try {
        realRoot = fs.realpathSync(root);
        file = fs.realpathSync(path.join(realRoot, path.normalize(decoded)));
        if (fs.statSync(file).isDirectory()) {
            file = fs.realpathSync(path.join(file, "index.html"));
        }

        if (!fs.statSync(file).isFile()) {
            return undefined;
        }
    } catch {
        return undefined;
    }

    const relative = path.relative(realRoot, file);
    return relative.startsWith("..") || path.isAbsolute(relative) ? undefined : file;
}

/**
 * Rejects requests whose Host isn't this machine, so a web page can't read the documentation through
 * DNS rebinding. In a remote window VS Code forwards the port under another host name, so any is allowed.
 */
export function isAllowedHost(host: string | undefined, anyHost: boolean): boolean {
    if (anyHost) {
        return true;
    }

    if (!host) {
        return false;
    }

    const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
    return ["127.0.0.1", "localhost", "[::1]"].includes(name.toLowerCase());
}

function handler(root: string, anyHost: boolean): http.RequestListener {
    return (request, response) => {
        const send = (status: number, text: string, headers: http.OutgoingHttpHeaders = {}) => {
            response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
            response.end(request.method === "HEAD" ? undefined : text);
        };

        if (!isAllowedHost(request.headers.host, anyHost)) {
            send(403, "Forbidden");
            return;
        }

        if (request.method !== "GET" && request.method !== "HEAD") {
            send(405, "Method Not Allowed", { Allow: "GET, HEAD" });
            return;
        }

        const file = resolveFile(root, request.url ?? "/");
        if (!file) {
            send(404, "Not Found");
            return;
        }

        response.writeHead(200, {
            "Content-Type": contentType(file),
            // The documentation changes whenever it's generated again.
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
        });
        if (request.method === "HEAD") {
            response.end();
            return;
        }

        const stream = fs.createReadStream(file);
        stream.on("error", () => response.destroy());
        stream.pipe(response);
    };
}

/** Why the server couldn't start on the configured port. */
export class DocsServerError extends Error {
    constructor(
        message: string,
        public readonly code: string | undefined,
        public readonly port: number,
    ) {
        super(message);
    }
}

interface Running {
    server: http.Server;
    root: string;
    /** The port asked for: 0 means any free port. */
    requestedPort: number;
    port: number;
}

/**
 * One server per documentation folder. Nothing listens until url() is called, which happens only when
 * the user asks to open the documentation; it then keeps running until the extension stops.
 */
export class DocsServer {
    private readonly running = new Map<string, Running>();

    constructor(private readonly anyHost: () => boolean = () => false) {}

    /** How many folders are being served. */
    public get serving(): number {
        return this.running.size;
    }

    /**
     * The http://127.0.0.1:<port>/ address serving `root`, starting a server for it when needed.
     * `port` 0 picks a free port. Throws DocsServerError when the port can't be used.
     */
    public async url(root: string, port: number): Promise<string> {
        const key = path.resolve(root);
        let entry = this.running.get(key);
        if (entry && entry.requestedPort !== port) {
            await this.close(entry);
            entry = undefined;
        }

        if (!entry) {
            // The same port may be in use by this extension for another folder: move it here.
            for (const other of this.running.values()) {
                if (port !== 0 && other.port === port) {
                    await this.close(other);
                }
            }

            entry = await this.listen(key, port);
            this.running.set(key, entry);
        }

        return `http://127.0.0.1:${entry.port}/`;
    }

    public dispose(): void {
        for (const entry of [...this.running.values()]) {
            void this.close(entry);
        }
    }

    private listen(root: string, port: number): Promise<Running> {
        return new Promise((resolve, reject) => {
            const server = http.createServer(handler(root, this.anyHost()));
            server.once("error", (error: NodeJS.ErrnoException) => {
                reject(new DocsServerError(error.message, error.code, port));
            });
            server.listen(port, "127.0.0.1", () => {
                const address = server.address() as AddressInfo;
                resolve({ server, root, requestedPort: port, port: address.port });
            });
        });
    }

    private close(entry: Running): Promise<void> {
        this.running.delete(entry.root);
        return new Promise((resolve) => {
            entry.server.close(() => resolve());
            entry.server.closeAllConnections();
        });
    }
}
