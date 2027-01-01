import { describe, expect, it } from "vitest";

import type { ChatMessage } from "../index.js";
import { RESULT_ID_METADATA_KEY } from "../util/historyIndex";
import {
  CLEAR_STUB_PREFIX,
  isClearedToolResult,
} from "../util/toolResultClear";
import { contextLimits } from "./contextThresholds";
import { compileChatMessages, estimatePromptTokens } from "./countTokens";

const MODEL = "gpt-4";

const body = (i: number) => `FILEBODY${i} ` + "word ".repeat(400);

function session(rounds: number): ChatMessage[] {
  const out: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "LATEST QUESTION" },
  ];
  for (let i = 0; i < rounds; i++) {
    out.push({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `t${i}`,
          type: "function",
          function: {
            name: "read_file",
            arguments: JSON.stringify({ filepath: `f${i}.ts` }),
          },
        },
      ],
    });
    out.push({
      role: "tool",
      content: body(i),
      toolCallId: `t${i}`,
      metadata: { [RESULT_ID_METADATA_KEY]: `r${i + 1}` },
    });
  }
  return out;
}

const compile = (msgs: ChatMessage[], knownContextLength: number) =>
  compileChatMessages({
    modelName: MODEL,
    msgs,
    knownContextLength,
    maxTokens: 500,
    supportsImages: false,
    contextClass: "cloud",
  });

/** A window that puts `msgs` in the prepare-to-force band. */
function windowInBand(msgs: ChatMessage[]): number {
  const size = estimatePromptTokens(MODEL, msgs);
  // Cloud prepare 75%, force 90%: aim at 82% of the window.
  return Math.ceil(size / 0.82);
}

describe("compileChatMessages pre-summary tool-result clear", () => {
  it("does not clear below the prepare mark", () => {
    const msgs = session(4);
    const { compiledChatMessages, didPrune } = compile(msgs, 200_000);
    expect(didPrune).toBe(false);
    expect(JSON.stringify(compiledChatMessages)).not.toContain(
      CLEAR_STUB_PREFIX,
    );
    expect(JSON.stringify(compiledChatMessages)).toContain("FILEBODY0");
  });

  it("clears older large results between prepare and force, and keeps the current round", () => {
    const msgs = session(12);
    const window = windowInBand(msgs);
    const limits = contextLimits(window, 500, "cloud");
    const size = estimatePromptTokens(MODEL, msgs);
    expect(size).toBeGreaterThanOrEqual(limits.prepareAt);
    expect(size).toBeLessThan(limits.forceAt);

    const copy = JSON.stringify(msgs);
    const { compiledChatMessages, didPrune } = compile(msgs, window);
    expect(JSON.stringify(msgs)).toBe(copy);
    expect(didPrune).toBe(false);

    const tools = compiledChatMessages.filter((m) => m.role === "tool");
    expect(tools.length).toBe(12);
    const last = tools.at(-1);
    expect(last?.role === "tool" && last.content).toContain("FILEBODY11");
    expect(last?.role === "tool" && isClearedToolResult(last)).toBe(false);

    const cleared = tools.filter(
      (m) => m.role === "tool" && isClearedToolResult(m),
    );
    expect(cleared.length).toBeGreaterThan(0);
    for (const m of cleared) {
      if (m.role !== "tool") continue;
      expect(m.content).toMatch(/recall with id r\d+/);
      expect(m.content).not.toMatch(/FILEBODY\d+/);
    }

    const users = compiledChatMessages.filter((m) => m.role === "user");
    expect(
      users.some((m) => String(m.content).includes("LATEST QUESTION")),
    ).toBe(true);
  });

  it("does not clear at force: prune stays the safety net", () => {
    const msgs = session(12);
    const size = estimatePromptTokens(MODEL, msgs);
    // Force is 90% of the window, so a window of size/0.95 is past force
    // and still large enough that prune, not a refusal, is the outcome.
    const window = Math.floor(size / 0.95);
    const limits = contextLimits(window, 500, "cloud");
    expect(size).toBeGreaterThanOrEqual(limits.forceAt);

    const { compiledChatMessages, didPrune } = compile(msgs, window);
    expect(JSON.stringify(compiledChatMessages)).not.toContain(
      CLEAR_STUB_PREFIX,
    );
    expect(didPrune).toBe(true);
    const users = compiledChatMessages.filter((m) => m.role === "user");
    expect(
      users.some((m) => String(m.content).includes("LATEST QUESTION")),
    ).toBe(true);
  });

  it("clears unstamped results before a compaction, naming rN from request order", () => {
    const msgs = session(12).map((m) => {
      if (m.role !== "tool") return m;
      const { metadata: _ids, ...rest } = m;
      return rest;
    });
    const window = windowInBand(msgs);
    const { compiledChatMessages } = compile(msgs, window);
    const cleared = compiledChatMessages.filter(
      (m) => m.role === "tool" && isClearedToolResult(m),
    );
    expect(cleared.length).toBeGreaterThan(0);
    expect(
      cleared.some((m) => m.role === "tool" && m.content.includes("id r1")),
    ).toBe(true);
  });

  it("does not clear a result whose parallel call is still open", () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "LATEST QUESTION" },
    ];
    for (let i = 0; i < 10; i++) {
      msgs.push({
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: `t${i}`,
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ filepath: `f${i}.ts` }),
            },
          },
        ],
      });
      msgs.push({
        role: "tool",
        content: body(i),
        toolCallId: `t${i}`,
        metadata: { [RESULT_ID_METADATA_KEY]: `r${i + 1}` },
      });
    }
    msgs.push({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "open-a",
          type: "function",
          function: { name: "read_file", arguments: '{"filepath":"a.ts"}' },
        },
        {
          id: "open-b",
          type: "function",
          function: { name: "read_file", arguments: '{"filepath":"b.ts"}' },
        },
      ],
    });
    msgs.push({
      role: "tool",
      content: body(99),
      toolCallId: "open-a",
      metadata: { [RESULT_ID_METADATA_KEY]: "r99" },
    });

    const window = windowInBand(msgs);
    const { compiledChatMessages } = compile(msgs, window);
    const open = compiledChatMessages.find(
      (m) => m.role === "tool" && m.toolCallId === "open-a",
    );
    expect(open?.role === "tool" && open.content).toContain("FILEBODY99");
  });
});
