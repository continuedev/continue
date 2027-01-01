import { JSONContent } from "@tiptap/core";
import { processEditorContent } from "../components/mainInput/TipTapEditor/utils/processEditorContent";
import { stripImages } from "core/util/messageContent";

/** Appended after the conversation so the cached prefix stays the same. */
export const SIDE_QUESTION_INSTRUCTION =
  "This is a side question about the conversation so far. Answer it directly from that context. Do not call tools. This exchange is not part of the conversation.";

const BTW_TEXT = /^\/btw(?:\s+([\s\S]*))?$/i;

export type SideQuestionParse =
  { kind: "none" } | { kind: "empty" } | { kind: "question"; question: string };

function editorPlainText(editorState: JSONContent): string {
  const { parts } = processEditorContent(editorState);
  return stripImages(parts).trim();
}

/**
 * `/btw` typed as text, or chosen from the slash-command list (a prompt
 * block named `btw`). Anything else is a normal message.
 */
export function parseSideQuestion(editorState: JSONContent): SideQuestionParse {
  const { slashCommandName } = processEditorContent(editorState);
  if (slashCommandName && slashCommandName.toLowerCase() === "btw") {
    const question = editorPlainText(editorState);
    return question ? { kind: "question", question } : { kind: "empty" };
  }

  const text = editorPlainText(editorState);
  const match = text.match(BTW_TEXT);
  if (!match) return { kind: "none" };
  const question = (match[1] ?? "").trim();
  return question ? { kind: "question", question } : { kind: "empty" };
}

export function isSideQuestion(editorState: JSONContent): boolean {
  return parseSideQuestion(editorState).kind !== "none";
}
