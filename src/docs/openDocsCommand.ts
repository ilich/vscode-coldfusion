import * as vscode from "vscode";
import type { DocBoxUi } from "../docbox/DocBoxCommands";
import type { DocEntry } from "./docsFile";
import type { LuceeDocs } from "./LuceeDocs";
import { findDocs, isScriptOnly } from "./LuceeDocsHoverProvider";

export type DocsUi = Pick<DocBoxUi, "pick" | "openExternal">;

interface EntryItem extends vscode.QuickPickItem {
    entry: DocEntry;
}

const PLACEHOLDER = "Open Lucee documentation for…";

/** Opens the page for the word at the cursor; a quick pick for several matches or none. */
export async function openLuceeDocs(
    editor: vscode.TextEditor | undefined,
    docs: LuceeDocs | undefined,
    ui: DocsUi,
): Promise<void> {
    if (!docs) {
        return;
    }

    const match = editor
        ? findDocs(
              docs,
              editor.document.getText(),
              editor.document.offsetAt(editor.selection.active),
              isScriptOnly(editor.document),
          )
        : undefined;

    let entry: DocEntry | undefined;
    if (match && match.entries.length === 1) {
        entry = match.entries[0];
    } else {
        const items: EntryItem[] = match
            ? match.entries.map((e) => ({ label: e.name, description: e.member?.type, entry: e }))
            : docs
                  .all()
                  .map((e) => ({ label: e.name, description: docs.tag(e.name) === e ? "tag" : "function", entry: e }));
        entry = (await ui.pick(items, PLACEHOLDER))?.entry;
    }

    if (entry) {
        await ui.openExternal(vscode.Uri.parse(entry.url));
    }
}
