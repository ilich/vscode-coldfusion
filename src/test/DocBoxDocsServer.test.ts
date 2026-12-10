import * as assert from "assert";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { contentType, DocsServer, DocsServerError, isAllowedHost, resolveFile } from "../docbox/DocsServer";

/** A raw request, so the test controls the method, path and Host header exactly. */
function request(
    base: string,
    rawPath: string,
    options: { method?: string; host?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
    const url = new URL(base);
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: url.hostname,
                port: url.port,
                path: rawPath,
                method: options.method ?? "GET",
                headers: { Host: options.host ?? url.host },
            },
            (response) => {
                let body = "";
                response.setEncoding("utf8");
                response.on("data", (chunk: string) => (body += chunk));
                response.on("end", () =>
                    resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
                );
            },
        );
        req.on("error", reject);
        req.end();
    });
}

suite("DocBox documentation server", () => {
    let root: string;
    let docs: string;
    let server: DocsServer;

    setup(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "docs-server-")));
        docs = path.join(root, "docs");
        fs.mkdirSync(path.join(docs, "models", "user"), { recursive: true });
        fs.writeFileSync(path.join(docs, "index.html"), "<h1>Docs</h1>");
        fs.writeFileSync(path.join(docs, "models", "user", "User Service.html"), "<h1>UserService</h1>");
        fs.writeFileSync(path.join(docs, "app.js"), "console.log(1);");
        fs.writeFileSync(path.join(root, "secret.txt"), "secret");
        server = new DocsServer();
    });

    teardown(() => {
        server.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test("resolves files inside the folder only", () => {
        assert.strictEqual(resolveFile(docs, "/"), path.join(docs, "index.html"));
        assert.strictEqual(resolveFile(docs, "/index.html?x=1#top"), path.join(docs, "index.html"));
        assert.strictEqual(
            resolveFile(docs, "/models/user/User%20Service.html"),
            path.join(docs, "models", "user", "User Service.html"),
        );
        assert.strictEqual(resolveFile(docs, "/../secret.txt"), undefined);
        assert.strictEqual(resolveFile(docs, "/%2e%2e/secret.txt"), undefined);
        assert.strictEqual(resolveFile(docs, "/..%2fsecret.txt"), undefined);
        assert.strictEqual(resolveFile(docs, "/models"), undefined, "a folder without index.html");
        assert.strictEqual(resolveFile(docs, "/missing.html"), undefined);
        assert.strictEqual(resolveFile(docs, "/%00index.html"), undefined);
        assert.strictEqual(resolveFile(docs, "/%E0%A4%A"), undefined, "malformed escape");
    });

    test("doesn't follow symbolic links out of the folder", function () {
        try {
            fs.symlinkSync(path.join(root, "secret.txt"), path.join(docs, "link.txt"));
        } catch {
            this.skip();
        }

        assert.strictEqual(resolveFile(docs, "/link.txt"), undefined);
    });

    test("content types and allowed hosts", () => {
        assert.strictEqual(contentType("a/Index.HTML"), "text/html; charset=utf-8");
        assert.strictEqual(contentType("a.js"), "text/javascript; charset=utf-8");
        assert.strictEqual(contentType("a.woff2"), "font/woff2");
        assert.strictEqual(contentType("a.bin"), "application/octet-stream");
        assert.ok(isAllowedHost("127.0.0.1:8080", false));
        assert.ok(isAllowedHost("localhost:8080", false));
        assert.ok(isAllowedHost("[::1]:8080", false));
        assert.ok(!isAllowedHost("evil.example:8080", false));
        assert.ok(!isAllowedHost(undefined, false));
        assert.ok(isAllowedHost("evil.example:8080", true));
    });

    test("doesn't listen until asked for a URL", () => {
        assert.strictEqual(server.serving, 0);
    });

    test("serves the folder on 127.0.0.1 and refuses everything else", async () => {
        const base = await server.url(docs, 0);
        assert.strictEqual(server.serving, 1);
        assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/$/);

        const index = await request(base, "/");
        assert.strictEqual(index.status, 200);
        assert.strictEqual(index.body, "<h1>Docs</h1>");
        assert.strictEqual(index.headers["content-type"], "text/html; charset=utf-8");
        assert.strictEqual(index.headers["cache-control"], "no-cache");

        const page = await request(base, "/models/user/User%20Service.html");
        assert.strictEqual(page.body, "<h1>UserService</h1>");
        assert.strictEqual((await request(base, "/app.js")).headers["content-type"], "text/javascript; charset=utf-8");

        assert.strictEqual((await request(base, "/../secret.txt")).status, 404);
        assert.strictEqual((await request(base, "/%2e%2e/secret.txt")).status, 404);
        assert.strictEqual((await request(base, "/missing.html")).status, 404);
        assert.strictEqual((await request(base, "/index.html", { method: "POST" })).status, 405);
        assert.strictEqual((await request(base, "/index.html", { host: "evil.example" })).status, 403);

        const head = await request(base, "/index.html", { method: "HEAD" });
        assert.strictEqual(head.status, 200);
        assert.strictEqual(head.body, "");
    });

    test("serves new files without restarting, and reuses the server", async () => {
        const base = await server.url(docs, 0);
        fs.writeFileSync(path.join(docs, "new.html"), "new");
        assert.strictEqual((await request(base, "/new.html")).body, "new");
        assert.strictEqual(await server.url(docs, 0), base);
    });

    test("uses the configured port, moves when it changes, and reports a port in use", async () => {
        const free = Number(new URL(await server.url(docs, 0)).port);
        // Asking for a specific port restarts the server there.
        assert.strictEqual(await server.url(docs, free), `http://127.0.0.1:${free}/`);

        // Another folder configured with the same port takes it over.
        const other = path.join(root, "other");
        fs.mkdirSync(other);
        fs.writeFileSync(path.join(other, "index.html"), "other");
        assert.strictEqual(await server.url(other, free), `http://127.0.0.1:${free}/`);
        assert.strictEqual((await request(`http://127.0.0.1:${free}/`, "/")).body, "other");

        const second = new DocsServer();
        try {
            await assert.rejects(
                second.url(docs, free),
                (error: unknown) =>
                    error instanceof DocsServerError && error.code === "EADDRINUSE" && error.port === free,
            );
        } finally {
            second.dispose();
        }
    });
});
