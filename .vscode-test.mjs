import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
    files: "out/test/**/*.test.js",
    // Load only the extension under development so other extensions can't take focus
    // away from the editors the tests drive.
    launchArgs: ["--disable-extensions"],
    mocha: {
        ui: "tdd",
        timeout: 20000,
    },
});
