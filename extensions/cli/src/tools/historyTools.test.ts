import type { ChatHistoryItem } from "core/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const history: ChatHistoryItem[] = [];
vi.mock("../services/index.js", () => ({
  services: { chatHistory: { getHistory: () => history } },
}));

import { ALL_BUILT_IN_TOOLS } from "./allBuiltIns.js";
import { BUILT_IN_TOOL_NAMES } from "./builtInToolNames.js";
import {
  historyToolsOffered,
  recallTool,
  searchHistoryTool,
} from "./historyTools.js";

function user(text: string): ChatHistoryItem {
  return { message: { role: "user", content: text }, contextItems: [] };
}

function call(
  id: string,
  name: string,
  args: Record<string, unknown>,
  result: string,
): ChatHistoryItem {
  const toolCall = {
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  };
  return {
    message: { role: "assistant", content: "", toolCalls: [toolCall] },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: id,
        toolCall,
        status: "done",
        parsedArgs: args,
        output: [{ name: "Tool Result", description: "", content: result }],
      },
    ],
  };
}

beforeEach(() => {
  history.length = 0;
  history.push(
    user("why does the build fail"),
    call(
      "c1",
      "Read",
      { filepath: "src/build.ts" },
      "export const target = 'es2015';",
    ),
    call(
      "c2",
      "Bash",
      { command: "npm run build" },
      "error TS2550: Property 'flatMap' does not exist",
    ),
  );
});

describe("the CLI's history tools", () => {
  it("are registered under the names the permission layer knows", () => {
    const names = ALL_BUILT_IN_TOOLS.map((t) => t.name);
    for (const name of ["SearchHistory", "Recall"]) {
      expect(names).toContain(name);
      expect(BUILT_IN_TOOL_NAMES).toContain(name);
    }
    expect(searchHistoryTool.readonly).toBe(true);
    expect(recallTool.readonly).toBe(true);
  });

  it("are offered once a compaction or a large saved result can be recalled", () => {
    expect(historyToolsOffered()).toBe(false);
    history[1] = { ...history[1], conversationSummary: "Read src/build.ts." };
    expect(historyToolsOffered()).toBe(true);
  });

  it("are offered when a saved tool result is long enough to clear", () => {
    history[1] = { ...history[1], conversationSummary: undefined };
    history[2] = call(
      "c1",
      "Read",
      { filepath: "src/build.ts" },
      "x".repeat(600),
    );
    expect(historyToolsOffered()).toBe(true);
  });

  it("SearchHistory finds a result behind a summary and names the Recall call for it", async () => {
    history[2] = { ...history[2], conversationSummary: "The build fails." };
    const answer = await searchHistoryTool.run({ query: "flatMap TS2550" });
    expect(answer).toContain('-> Recall {"id":"r2"}');
    expect(answer).toContain("flatMap");
  });

  it("Recall returns the result by its id, the same after a compaction", async () => {
    const before = await recallTool.run({ id: "r1" });
    history[2] = { ...history[2], conversationSummary: "The build fails." };
    const after = await recallTool.run({ id: "r1" });
    expect(after).toBe(before);
    expect(after).toContain("r1 Read src/build.ts");
    expect(after).toContain("es2015");
  });

  it("a miss names the other tool, in the CLI's own tool names", async () => {
    const unknown = await recallTool.run({ id: "r9" });
    expect(unknown).toContain("r1 to r2");
    expect(unknown).toContain("SearchHistory");
    const none = await searchHistoryTool.run({ query: "kubernetes" });
    expect(none).toContain("Search searches the files");
    for (const text of [unknown, none]) {
      expect(text).not.toMatch(/try again|retry/i);
    }
  });
});
