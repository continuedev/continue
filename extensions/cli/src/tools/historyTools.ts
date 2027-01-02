import type { ChatHistoryItem } from "core/index.js";
import { recallFromHistory } from "core/util/historyRecall.js";
import { searchHistoryAnswer } from "core/util/historySearch.js";

import { services } from "../services/index.js";

import type { Tool } from "./types.js";

/**
 * The session's own history as tools: SearchHistory finds what was said or
 * returned earlier by keyword, Recall returns one message or tool result by
 * its id. The CLI keeps the whole history when it compacts (compaction.ts),
 * so both read it from the session and an id is the same before and after a
 * compaction and after `cn --resume` (core/util/historyIndex.ts).
 *
 * Offered only once the history holds a summary (historyToolsOffered): until
 * then everything is still in the request and the two definitions would buy
 * nothing.
 */

const NAMES = {
  recall: "Recall",
  search: "SearchHistory",
  readFile: "Read",
  searchFiles: "Search",
} as const;

function sessionHistory(): readonly ChatHistoryItem[] {
  try {
    return services.chatHistory.getHistory();
  } catch {
    return [];
  }
}

const CLEAR_MIN_RESULT_CHARS = 600;

function resultChars(item: ChatHistoryItem): number {
  if (item.message.role === "tool") {
    return String(item.message.content ?? "").length;
  }
  return (item.toolCallStates ?? []).reduce(
    (n, state) =>
      n +
      (state.output ?? []).reduce(
        (m, part) => m + String(part.content ?? "").length,
        0,
      ),
    0,
  );
}

/** Whether Recall can return a result the request may leave out. */
export function historyToolsOffered(
  history: readonly ChatHistoryItem[] = sessionHistory(),
): boolean {
  if (history.some((item) => !!item.conversationSummary)) return true;
  return history.some((item) => resultChars(item) >= CLEAR_MIN_RESULT_CHARS);
}

export const searchHistoryTool: Tool = {
  name: "SearchHistory",
  displayName: "SearchHistory",
  description:
    "Search this conversation's earlier messages and tool results by keyword, including what a summary replaced. Returns short excerpts with ids; Recall returns the full text of an id. This searches the conversation, not the files.",
  parameters: {
    type: "object",
    required: ["query"],
    properties: {
      query: {
        type: "string",
        description:
          "Two to five words the message or output would contain: a file name, a function name, part of an error.",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  preprocess: async (args) => ({
    args,
    preview: [
      {
        type: "text",
        content: `Will search this conversation for "${String(args?.query ?? "")}"`,
      },
    ],
  }),
  run: async (args: { query?: unknown }): Promise<string> =>
    searchHistoryAnswer(
      sessionHistory(),
      { query: typeof args?.query === "string" ? args.query : "" },
      NAMES,
    ),
};

export const recallTool: Tool = {
  name: "Recall",
  displayName: "Recall",
  description:
    "Return the full text of an earlier tool result (id r12) or message (id m40) of this conversation. The id comes from SearchHistory.",
  parameters: {
    type: "object",
    required: ["id"],
    properties: {
      id: { type: "string", description: "The id, for example r12." },
      line: {
        type: "number",
        description: "First line to return, for a long text. Defaults to 1.",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  preprocess: async (args) => ({
    args,
    preview: [
      {
        type: "text",
        content: `Will read ${String(args?.id ?? "")} of this conversation again`,
      },
    ],
  }),
  run: async (args: { id?: unknown; line?: unknown }): Promise<string> => {
    const line = Number(args?.line);
    return recallFromHistory(
      sessionHistory(),
      {
        id: typeof args?.id === "string" ? args.id : String(args?.id ?? ""),
        ...(Number.isFinite(line) && line > 0 && { line }),
      },
      NAMES,
    );
  },
};
