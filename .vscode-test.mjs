import * as fs from "node:fs";
import * as path from "node:path";
import { defineConfig } from "@vscode/test-cli";

// User settings for the throwaway test profile (.vscode-test/user-data, the test-cli default).
// The comment-command tests drive built-in commands that act on the *focused* editor. If the
// Chat input takes focus at startup while the test window isn't the foreground app, VS Code
// never notices focus moving back to our editor and every such test silently does nothing.
// So keep Chat and other startup UI out of the way.
const userSettings = {
    "chat.disableAIFeatures": true,
    "workbench.startupEditor": "none",
    "workbench.secondarySideBar.defaultVisibility": "hidden",
    "workbench.tips.enabled": false,
};
const settingsFile = path.join(import.meta.dirname, ".vscode-test", "user-data", "User", "settings.json");
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
fs.writeFileSync(settingsFile, JSON.stringify(userSettings, null, 4) + "\n");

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
