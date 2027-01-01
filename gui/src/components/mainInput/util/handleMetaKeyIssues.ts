import { Editor } from "@tiptap/react";
import { KeyboardEvent } from "react";
import { getPlatform, isWebEnvironment } from "../../../util";
import { CodeBlock } from "../TipTapEditor/extensions";

const isWebEnv = isWebEnvironment();

/**
 * This handles various keypress issues when OSR is enabled
 */
export const handleJetBrainsOSRMetaKeyIssues = (
  e: KeyboardEvent,
  editor: Editor,
) => {
  const selection = window.getSelection();
  const alter = e.shiftKey ? "extend" : "move";
  const platform = getPlatform();

  const handlers: Record<string, () => void> = {
    Backspace: () => handleJetBrainsMetaBackspace(editor),
    ArrowLeft: () =>
      selection?.modify(
        alter,
        "backward",
        platform === "mac" ? "lineboundary" : "word",
      ),
    ArrowRight: () =>
      selection?.modify(
        alter,
        "forward",
        platform === "mac" ? "lineboundary" : "word",
      ),
    ArrowDown: () => selection?.modify(alter, "forward", "documentboundary"),
    ArrowUp: () => {
      selection?.modify(alter, "backward", "documentboundary");
    },
  };

  if (e.key in handlers) {
    e.stopPropagation();
    e.preventDefault();
    handlers[e.key]();
  }
};

/**
 * Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y: the chords the editor's undo and redo keymap binds, and no others. The caller checks the Ctrl/Cmd modifier.
 * With Shift held the key arrives as a capital.
 */
export function isUndoRedoKey(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey">,
): boolean {
  if (e.altKey) return false;
  const key = e.key.toLowerCase();
  return key === "z" || (key === "y" && !e.shiftKey);
}

/**
 * Undo and redo in the VS Code chat input. The editor's own keymap has
 * already taken the step on this same event, so nothing is undone here: the
 * event is only kept from VS Code, which answers these keys by sending an
 * undo or redo back to the page, and that took a second step.
 *
 * Answers whether the event was one of these keys pressed in the editor.
 */
export function keepUndoRedoInEditor(e: KeyboardEvent, editor: Editor) {
  if (!isUndoRedoKey(e) || !editor.view.dom.contains(e.target as Node)) {
    return false;
  }
  e.stopPropagation();
  return true;
}

/**
 * This handles reported issues with cut/copy/paste in .ipynb files in VSC
 */
export const handleVSCMetaKeyIssues = async (
  e: KeyboardEvent,
  editor: Editor,
) => {
  const text = editor.state.doc.textBetween(
    editor.state.selection.from,
    editor.state.selection.to,
  );

  const handlers: Record<string, () => Promise<void>> = {
    x: () => handleCutOperation(text, editor),
    c: () => handleCopyOperation(text),
    v: () => handlePasteOperation(editor),
  };

  if (e.key in handlers) {
    e.stopPropagation();
    e.preventDefault();
    await handlers[e.key]();
  }
};

const deleteSingleWord = (editor: Editor) => {
  const textContent =
    editor.state.doc.resolve(editor.state.selection.from).parent.textContent ??
    "";

  const cursorPosition = editor.state.selection.from;
  const nodeStartPosition = editor.state.doc.resolve(cursorPosition).start();

  const textBeforeCursor = textContent.slice(
    0,
    cursorPosition - nodeStartPosition,
  );

  // Match the last word including any trailing whitespace
  const lastWordMatch = textBeforeCursor.match(/\S+\s*$/);

  if (lastWordMatch) {
    const lastWordWithSpace = lastWordMatch[0];
    editor.commands.deleteRange({
      from: editor.state.selection.from - lastWordWithSpace.length,
      to: editor.state.selection.from,
    });
  }
};

export const handleJetBrainsMetaBackspace = (editor: Editor) => {
  const { doc } = editor.state;

  for (let i = doc.content.childCount - 1; i >= 0; i--) {
    const node = doc.content.child(i);

    if (node.type.name === CodeBlock.name) {
      continue;
    }

    // For Linux/Windows, only delete the word to the left of the cursor
    const platform = getPlatform();
    if (platform !== "mac") {
      deleteSingleWord(editor);
      break;
    }

    editor.commands.deleteNode(node.type.name);
  }

  // Add an empty string so the user can keep typing
  editor.commands.createParagraphNear();
};

export const handleCutOperation = async (text: string, editor: Editor) => {
  if (isWebEnv) {
    await navigator.clipboard.writeText(text);
    editor.commands.deleteSelection();
  } else {
    document.execCommand("cut");
  }
};

export const handleCopyOperation = async (text: string) => {
  if (isWebEnv) {
    await navigator.clipboard.writeText(text);
  } else {
    document.execCommand("copy");
  }
};

export const handlePasteOperation = async (editor: Editor) => {
  if (isWebEnv) {
    const clipboardText = await navigator.clipboard.readText();
    editor.commands.insertContent(clipboardText);
  } else {
    document.execCommand("paste");
  }
};
