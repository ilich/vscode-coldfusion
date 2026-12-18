import * as vscode from "vscode";
import type { DocBoxUi } from "../docbox/DocBoxCommands";
import type { DocEntry } from "./docsFile";
import type { LuceeDocs } from "./LuceeDocs";
import { CFML_LANGUAGES } from "../languages";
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

    const cfmlEditor = editor && CFML_LANGUAGES.includes(editor.document.languageId) ? editor : undefined;
    const match = cfmlEditor
        ? findDocs(
              docs,
              cfmlEditor.document.getText(),
              cfmlEditor.document.offsetAt(cfmlEditor.selection.active),
              isScriptOnly(cfmlEditor.document),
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
