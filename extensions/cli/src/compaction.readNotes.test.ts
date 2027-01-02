import type { ModelConfig } from "@continuedev/config-yaml";
import type { ChatHistoryItem, ToolCallState } from "core/index.js";
import { describe, expect, it, vi } from "vitest";

import {
  requestInputTokens,
  shouldAutoCompact,
  summaryItem,
  tailStart,
} from "./compaction.js";

vi.mock("gpt-tokenizer", () => ({
  encode: (text: string) => new Array(Math.ceil(text.length / 4)),
}));

/*
 * A Read note (core/tools/readDedup.ts) whose copy a compaction summarised
 * is sent as the full text it carries, so every count of what a request
 * sends counts that text, not the short note.
 */

const model = (contextLength: number, maxTokens = 200): ModelConfig => ({
  name: "test-model",
  model: "test",
  provider: "openai",
  defaultCompletionOptions: { contextLength, maxTokens },
});

const user = (content: string): ChatHistoryItem => ({
  message: { role: "user", content },
  contextItems: [],
});
const answer = (content: string): ChatHistoryItem => ({
  message: { role: "assistant", content },
  contextItems: [],
});

/** A Read whose result is a short note standing for `fullTokens` of text. */
function note(id: string, copyOf: string, fullTokens: number): ChatHistoryItem {
  const full = `Content of a.ts:\n${"x".repeat(fullTokens * 4)}`;
  const state: ToolCallState = {
    toolCallId: id,
    toolCall: {
      id,
      type: "function",
      function: { name: "Read", arguments: '{"filepath":"a.ts"}' },
    },
    status: "done",
    parsedArgs: { filepath: "a.ts" },
    output: [
      {
        name: "Tool Result",
        description: "",
        content: "[already in context] a.ts is identical to your Read result.",
        readDedup: {
          copyOf,
          copySource: "read",
          full,
          startLine: 1,
          whole: true,
          path: "a.ts",
          tool: "Read",
        },
      },
    ],
  };
  return {
    message: {
      role: "assistant",
      content: "",
      toolCalls: [state.toolCall],
    },
    contextItems: [],
    toolCallStates: [state],
  };
}

describe("what a request sends counts a note as the text it is sent as", () => {
  // After a compaction: the copy (call "gone") is before the summary
  const compacted = () => [
    user("old"),
    summaryItem("SUMMARY", 2),
    user("go on"),
    note("n1", "gone", 800),
  ];

  it("the request's input tokens count the full text", () => {
    const tokens = requestInputTokens({
      chatHistory: compacted(),
      model: model(1000),
    });
    expect(tokens).toBeGreaterThan(800);
  });

  it("the first request after a compaction compacts again when the full text does not fit", () => {
    // Cloud force is 90% of 1000: the expanded note is over that
    expect(
      shouldAutoCompact({ chatHistory: compacted(), model: model(1000) }),
    ).toBe(true);
  });

  it("a note whose copy is still sent is counted as the note", () => {
    const history = [user("go"), note("n1", "n1", 800)];
    // its own call holds the copy: present, so not expanded
    expect(
      requestInputTokens({ chatHistory: history, model: model(1000) }),
    ).toBeLessThan(200);
  });

  it("the tail a compaction keeps counts a note at its full text", () => {
    const history: ChatHistoryItem[] = [];
    for (let i = 0; i < 40; i++) {
      history.push(user(`ask ${i} ${"q".repeat(400)}`), answer(`a ${i}`));
    }
    // The newest turn: a note standing for far more than the tail may hold
    history.push(user("last"), note("n1", "c-earlier", 4000));
    // window 10,000: the verbatim tail may be about 1,000 tokens.
    // The newest turn stays even when its full Read note is over that share.
    const end = tailStart(history, model(10_000, 500));
    expect(end).toBeLessThan(history.length);
    expect(history[end]?.message.role).toBe("user");
  });
});
