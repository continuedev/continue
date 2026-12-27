// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Editor } from "@tiptap/react";
import type { KeyboardEvent } from "react";
import { isWebEnvironment } from "../../../util";
import { insertPlainText } from "../TipTapEditor/extensions/PlainTextPaste";

const isWebEnv = isWebEnvironment();

/**
 * This handles reported issues with cut/copy/paste in .ipynb files in VSC
 */
export const handleVSCMetaKeyIssues = async (
  e: KeyboardEvent,
  editor: Editor,
) => {
  const key = e.key.toLowerCase();
  const hasSelection = !editor.state.selection.empty;

  // コピー・カットは選択範囲があるときだけ横取りする。
  // 選択なしの Ctrl+C/Ctrl+X でクリップボードやネイティブ操作を壊さない。
  if (key === "c" || key === "x") {
    if (e.shiftKey || !hasSelection) {
      return;
    }
  }

  const text = hasSelection
    ? editor.state.doc.textBetween(
        editor.state.selection.from,
        editor.state.selection.to,
        "\n",
      )
    : "";

  const handlers: Record<string, () => Promise<void>> = {
    x: () => handleCutOperation(text, editor),
    c: () => handleCopyOperation(text),
    v: () => handlePasteOperation(editor),
    z: () => {
      return e.shiftKey
        ? handleRedoOperation(editor)
        : handleUndoOperation(editor);
    },
  };

  const handler = handlers[key];
  if (!handler) {
    return;
  }

  e.stopPropagation();
  e.preventDefault();
  await handler();
};

export const handleCutOperation = async (text: string, editor: Editor) => {
  if (!text) {
    return;
  }

  if (isWebEnv) {
    await navigator.clipboard.writeText(text);
    editor.commands.deleteSelection();
    return;
  }

  try {
    await navigator.clipboard.writeText(text);
    editor.commands.deleteSelection();
  } catch {
    document.execCommand("cut");
  }
};

export const handleCopyOperation = async (text: string) => {
  if (!text) {
    return;
  }

  try {
    await navigator.clipboard.writeText(text);
  } catch {
    document.execCommand("copy");
  }
};

export const handlePasteOperation = async (editor: Editor) => {
  if (isWebEnv) {
    // Plain-text-only paste: insert the clipboard text verbatim, converting
    // newlines into paragraphs (mirrors the PlainTextPaste editor extension).
    const clipboardText = await navigator.clipboard.readText();
    if (clipboardText) {
      insertPlainText(editor.view, clipboardText);
    }
  } else {
    // The resulting paste event is intercepted by the PlainTextPaste
    // extension, which inserts text/plain only.
    document.execCommand("paste");
  }
};

export const handleUndoOperation = (editor: Editor): Promise<void> => {
  editor.commands.undo();
  return Promise.resolve();
};

export const handleRedoOperation = (editor: Editor): Promise<void> => {
  editor.commands.redo();
  return Promise.resolve();
};
