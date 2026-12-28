import { describe, expect, it } from "vitest";
import type {
  ChatHistoryItem,
  Tool,
  ToolCall,
  ToolCallState,
} from "../index.js";
import { slimHistory, slimItem, slimTool } from "./slimHistory";

const TOOL: Tool = {
  type: "function",
  function: {
    name: "read_file",
    description: "Read a file. ".repeat(200),
    parameters: {
      type: "object",
      properties: { filepath: { type: "string" } },
    },
    strict: true,
  },
  displayTitle: "Read file",
  wouldLikeTo: "read {{{ filepath }}}",
  isCurrently: "reading {{{ filepath }}}",
  hasAlready: "read {{{ filepath }}}",
  readonly: true,
  isInstant: true,
  group: "Built-In",
  faviconUrl: "https://example.test/icon.png",
  toolCallIcon: "FolderIcon",
  uri: "mcp://x",
  originalFunctionName: "read",
  systemMessageDescription: { prefix: "To read a file, use\n".repeat(50) },
  defaultToolPolicy: "allowedWithoutPermission",
};

const CALL: ToolCall = {
  id: "c1",
  type: "function",
  function: { name: "read_file", arguments: '{"filepath":"a.ts"}' },
};

const state = (
  status: ToolCallState["status"],
  over: Partial<ToolCallState> = {},
): ToolCallState => ({
  toolCallId: "c1",
  toolCall: { ...CALL, function: { ...CALL.function } },
  status,
  parsedArgs: { filepath: "a.ts" },
  tool: TOOL,
  output: [{ name: "a.ts", description: "", content: "body" }],
  ...over,
});

const assistant = (
  states: ToolCallState[],
  extra: Partial<ChatHistoryItem> = {},
): ChatHistoryItem => ({
  message: { role: "assistant", content: "", toolCalls: [CALL] },
  contextItems: [],
  toolCallStates: states,
  ...extra,
});

const log = (completion: string) => ({
  modelTitle: "m",
  modelProvider: "p",
  prompt: "[prompt not kept: older request]",
  completion,
});

describe("slimTool", () => {
  it("drops the model-facing text and keeps what the transcript draws", () => {
    const slim = slimTool(TOOL);
    expect(slim.function).toEqual({ name: "read_file" });
    expect(slim.systemMessageDescription).toBeUndefined();
    for (const key of [
      "displayTitle",
      "wouldLikeTo",
      "isCurrently",
      "hasAlready",
      "readonly",
      "isInstant",
      "group",
      "faviconUrl",
      "toolCallIcon",
      "uri",
      "originalFunctionName",
      "defaultToolPolicy",
      "type",
    ] as const) {
      expect(slim[key]).toEqual(TOOL[key]);
    }
  });

  it("is much smaller", () => {
    expect(JSON.stringify(slimTool(TOOL)).length).toBeLessThan(
      JSON.stringify(TOOL).length / 10,
    );
  });

  it("returns the same object when there is nothing to drop", () => {
    const slim = slimTool(TOOL);
    expect(slimTool(slim)).toBe(slim);
  });

  it("does not change the tool it was given", () => {
    const before = JSON.stringify(TOOL);
    slimTool(TOOL);
    expect(JSON.stringify(TOOL)).toBe(before);
  });
});

describe("slimItem tool calls", () => {
  it.each(["done", "errored", "canceled"] as const)(
    "slims the tool of a %s call",
    (status) => {
      const out = slimItem(assistant([state(status)]));
      expect(out.toolCallStates![0].tool!.function).toEqual({
        name: "read_file",
      });
      expect(out.toolCallStates![0].output).toEqual(state(status).output);
      expect(out.toolCallStates![0].parsedArgs).toEqual({ filepath: "a.ts" });
    },
  );

  it.each(["generating", "generated", "calling"] as const)(
    "leaves a %s call alone: it may still be called",
    (status) => {
      const item = assistant([state(status)]);
      expect(slimItem(item)).toBe(item);
    },
  );

  it("shares the message's tool call object instead of keeping a copy", () => {
    const item = assistant([state("done")]);
    const out = slimItem(item);
    expect(out.toolCallStates![0].toolCall).toBe(
      (out.message as { toolCalls: ToolCall[] }).toolCalls[0],
    );
  });

  it("does not share a call that differs from the message's", () => {
    const own = {
      ...CALL,
      function: { ...CALL.function, arguments: '{"filepath":"b.ts"}' },
    };
    const out = slimItem(assistant([state("done", { toolCall: own })]));
    expect(out.toolCallStates![0].toolCall).toBe(own);
  });

  it("slims each state of an item, leaving a running one as it is", () => {
    const running = state("calling", { toolCallId: "c2" });
    const out = slimItem(assistant([state("done"), running]));
    expect(out.toolCallStates![0].tool!.function).toEqual({
      name: "read_file",
    });
    expect(out.toolCallStates![1]).toBe(running);
  });

  it("handles a state with no tool", () => {
    const item = assistant([state("done", { tool: undefined })]);
    expect(() => slimItem(item)).not.toThrow();
  });

  it("does not change the item it was given", () => {
    const item = assistant([state("done")]);
    const before = JSON.stringify(item);
    slimItem(item);
    expect(JSON.stringify(item)).toBe(before);
  });
});

describe("slimItem prompt logs", () => {
  it("keeps every saved completion: the feedback buttons send the newest", () => {
    const item: ChatHistoryItem = {
      message: { role: "assistant", content: "hi" },
      contextItems: [],
      promptLogs: [{ ...log("the model's answer"), route: "acct" }],
    };
    expect(slimItem(item)).toBe(item);
  });

  it("slims the tool calls of an item and leaves its prompt logs as they are", () => {
    const logs = [log("the model's answer")];
    const out = slimItem(assistant([state("done")], { promptLogs: logs }));
    expect(out.toolCallStates![0].tool!.function).toEqual({
      name: "read_file",
    });
    expect(out.promptLogs).toBe(logs);
  });

  it("an item with neither is returned as it is", () => {
    const item: ChatHistoryItem = {
      message: { role: "user", content: "hi" },
      contextItems: [],
    };
    expect(slimItem(item)).toBe(item);
  });
});

describe("slimHistory", () => {
  it("is the same array when nothing needs slimming", () => {
    const history: ChatHistoryItem[] = [
      { message: { role: "user", content: "hi" }, contextItems: [] },
    ];
    expect(slimHistory(history)).toBe(history);
    expect(slimHistory([])).toEqual([]);
  });

  it("keeps the untouched items as the same objects", () => {
    const user: ChatHistoryItem = {
      message: { role: "user", content: "hi" },
      contextItems: [],
    };
    const fat = assistant([state("done")]);
    const out = slimHistory([user, fat]);
    expect(out[0]).toBe(user);
    expect(out[1]).not.toBe(fat);
  });

  it("is idempotent: slimming twice changes nothing more", () => {
    const once = slimHistory([assistant([state("done")])]);
    expect(slimHistory(once)).toBe(once);
  });

  it("gives the same JSON whether slimmed on save or on load", () => {
    const history = [assistant([state("done")])];
    const a = JSON.stringify(slimHistory(history));
    const b = JSON.stringify(slimHistory(JSON.parse(JSON.stringify(history))));
    expect(a).toBe(b);
  });
});
