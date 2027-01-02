import type { ChatHistoryItem } from "core/index.js";
import { describe, expect, it } from "vitest";

import { cannotFitMessage, prunedNotice, pruneToFit } from "./pruneToFit.js";

const user = (content: string): ChatHistoryItem => ({
  message: { role: "user", content },
  contextItems: [],
});
const reply = (content: string): ChatHistoryItem => ({
  message: { role: "assistant", content },
  contextItems: [],
});
const toolRound = (id: string, output: string): ChatHistoryItem => ({
  message: {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id,
        type: "function",
        function: { name: "Read", arguments: "{}" },
      },
    ],
  },
  contextItems: [],
  toolCallStates: [
    {
      toolCallId: id,
      toolCall: {
        id,
        type: "function",
        function: { name: "Read", arguments: "{}" },
      },
      status: "done",
      parsedArgs: {},
      output: [{ name: "Read", description: "", content: output }],
    },
  ],
});

const sizeOf = (history: ChatHistoryItem[]) =>
  history.reduce((n, item) => {
    const text = String(item.message.content ?? "");
    const tools = (item.toolCallStates ?? [])
      .flatMap((s) => s.output ?? [])
      .map((o) => o.content)
      .join("");
    return n + text.length + tools.length;
  }, 0);

const fits = (limit: number) => (history: ChatHistoryItem[]) => {
  const total = sizeOf(history);
  return total <= limit
    ? { isValid: true }
    : { isValid: false, error: `${total} > ${limit}` };
};

describe("pruneToFit", () => {
  it("leaves a history that fits alone", () => {
    const history = [user("hi"), reply("hello"), user("again")];
    const result = pruneToFit(history, fits(1000));
    expect(result.history).toBe(history);
    expect(result.removed).toBe(0);
    expect(result.validation.isValid).toBe(true);
    expect(result.stoppedAtPersonMessage).toBe(false);
  });

  it("never removes the person's latest message", () => {
    const history = [
      user("a".repeat(40)),
      reply("b".repeat(40)),
      user("c".repeat(40)),
    ];
    const result = pruneToFit(history, fits(50));
    expect(result.history.map((i) => i.message.role)).toContain("user");
    expect(result.history[2]).toBe(history[2]);
    expect(result.validation.isValid).toBe(false);
    expect(result.stoppedAtPersonMessage).toBe(true);
  });

  it("recalls the oldest post-summary tool results and keeps the newest turn", () => {
    const history = [
      user("start"),
      toolRound("c1", "OLD-RESULT-" + "x".repeat(80)),
      reply("mid"),
      user("now"),
      toolRound("c2", "NEW-RESULT-" + "y".repeat(20)),
    ];
    const result = pruneToFit(history, fits(130));
    expect(result.removed).toBeGreaterThan(0);
    expect(result.validation.isValid).toBe(true);
    const sent = JSON.stringify(result.history);
    expect(sent).toContain("NEW-RESULT-");
    expect(sent).not.toContain("OLD-RESULT-");
    expect(sent).toContain("Recall");
    expect(result.history[3]).toBe(history[3]);
    expect(result.history[4]).toBe(history[4]);
  });

  it("stops when recalling older results is not enough", () => {
    const history = [
      user("start"),
      toolRound("c1", "OLD-" + "x".repeat(40)),
      user("n".repeat(90)),
      toolRound("c2", "NEW-" + "y".repeat(50)),
    ];
    const result = pruneToFit(history, fits(40));
    expect(result.history.map((i) => i.message.role)).toContain("user");
    expect(JSON.stringify(result.history)).toContain("NEW-");
    expect(result.validation.isValid).toBe(false);
    expect(result.stoppedAtPersonMessage).toBe(true);
  });

  it("names Recall ids from the full session after a summary", () => {
    const summary = {
      message: { role: "user" as const, content: "Conversation summary" },
      contextItems: [],
      conversationSummary: "Conversation summary",
    };
    const full = [
      user("start"),
      toolRound("c1", "OLD-RESULT-" + "x".repeat(80)),
      reply("mid"),
      summary,
      user("now"),
      toolRound("c2", "MID-RESULT-" + "z".repeat(80)),
      reply("later"),
      user("again"),
      toolRound("c3", "NEW-RESULT-" + "y".repeat(20)),
    ];
    const sliced = full.slice(3);
    const result = pruneToFit(sliced, fits(80), undefined, full);
    expect(result.removed).toBeGreaterThan(0);
    expect(JSON.stringify(result.history)).toContain("r2");
    expect(JSON.stringify(result.history)).not.toContain("r1");
  });

  it("leaves a history with no tool results unchanged when it does not fit", () => {
    const history = [reply("a".repeat(60)), reply("b".repeat(60))];
    const result = pruneToFit(history, fits(50));
    expect(result.history).toEqual(history);
    expect(result.removed).toBe(0);
    expect(result.validation.isValid).toBe(false);
  });
});

describe("what the person is told", () => {
  it("says how many tool results were left out", () => {
    expect(prunedNotice(1)).toContain("oldest 1 tool result ");
    expect(prunedNotice(3)).toContain("oldest 3 tool results ");
    expect(prunedNotice(3)).toContain("/compact");
    expect(prunedNotice(3)).toContain("Recall");
  });

  it("the error says the latest message is kept and what to do", () => {
    const text = cannotFitMessage({
      removed: 2,
      stoppedAtPersonMessage: true,
      validation: { isValid: false, error: "Context length exceeded: x" },
    });
    expect(text).toContain("Context length validation failed");
    expect(text).toContain("Context length exceeded: x");
    expect(text).toContain("oldest 2 tool results left out");
    expect(text).toContain("/compact");
  });

  it("the error is the old one when the person's message was not the limit", () => {
    expect(
      cannotFitMessage({
        removed: 0,
        stoppedAtPersonMessage: false,
        validation: { isValid: false, error: "too big" },
      }),
    ).toBe("Context length validation failed: too big");
  });
});
