import type {
  ChatHistoryItem,
  ModelDescription,
  ToolCallState,
  ToolResultChatMessage,
} from "core";
import { readFileTool } from "core/tools/definitions/readFile";
import { RESULT_ID_METADATA_KEY } from "core/util/historyIndex";
import { describe, expect, it } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import type { RootState } from "../store";
import { buildChatRequest } from "./buildChatRequest";

/* Session rN is stamped even with history ageing off, so clearing still
 * names a result recall can answer after a compaction. */

const model: ModelDescription = {
  title: "Claude",
  model: "claude-sonnet-4-6",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
};
const FILE = "export function parse() {}\n";

function read(id: string): ChatHistoryItem {
  const state: ToolCallState = {
    toolCallId: id,
    toolCall: {
      id,
      type: "function",
      function: { name: "read_file", arguments: '{"filepath":"src/a.ts"}' },
    },
    status: "done",
    parsedArgs: { filepath: "src/a.ts" },
    output: [
      {
        name: "a.ts",
        description: "src/a.ts",
        content: FILE,
        uri: { type: "file", value: "file:///w/src/a.ts" },
      },
    ],
  };
  return {
    message: {
      id: `a-${id}`,
      role: "assistant",
      content: "",
      toolCalls: [state.toolCall],
    },
    contextItems: [],
    toolCallStates: [state],
  } as ChatHistoryItem;
}

function stateWith(history: ChatHistoryItem[]): RootState {
  const state = getEmptyRootState();
  return {
    ...state,
    config: {
      ...state.config,
      config: {
        ...state.config.config,
        historyAgeing: false,
        tools: [readFileTool],
        selectedModelByRole: {
          ...state.config.config.selectedModelByRole,
          chat: model,
        },
      },
    },
    session: { ...state.session, mode: "agent", history: history as any },
  };
}

const user = (content: string, summary?: string) =>
  ({
    message: { id: `u-${content}`, role: "user", content },
    contextItems: [],
    ...(summary && { conversationSummary: summary }),
  }) as ChatHistoryItem;

const toolMessages = (state: RootState) =>
  buildChatRequest(state).messages.filter(
    (m): m is ToolResultChatMessage => m.role === "tool",
  );

describe("session result ids on a compiled request", () => {
  it("stamps rN with ageing off, including after a summary", () => {
    const tools = toolMessages(
      stateWith([
        user("go"),
        read("c1"),
        user("summary", "what happened"),
        read("c2"),
      ]),
    );
    expect(tools.map((m) => m.metadata?.[RESULT_ID_METADATA_KEY])).toEqual([
      "r2",
    ]);
  });
});
