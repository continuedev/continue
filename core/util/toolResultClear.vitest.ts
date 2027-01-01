import { describe, expect, it } from "vitest";

import type { ChatMessage } from "..";
import { contextLimits } from "../llm/contextThresholds";
import { RESULT_ID_METADATA_KEY } from "./historyIndex";
import { SUMMARY_MESSAGE_PREFIX } from "./summaryMessage";
import {
  CLEAR_MIN_RESULT_CHARS,
  CLEAR_STUB_PREFIX,
  clearOldToolResults,
  currentToolRoundStart,
  inPreSummaryBand,
  isClearedToolResult,
  lastProtectedUserIndex,
  plannedTailBudget,
  plannedTailStart,
  withFallbackResultIds,
} from "./toolResultClear";

const big = (tag: string) => `${tag} ` + "x".repeat(CLEAR_MIN_RESULT_CHARS);

const tokensOf = (m: ChatMessage) =>
  typeof m.content === "string" ? m.content.length : 8;

const call = (
  id: string,
  name = "read_file",
  args = '{"filepath":"a.ts"}',
): ChatMessage => ({
  role: "assistant",
  content: "",
  toolCalls: [{ id, type: "function", function: { name, arguments: args } }],
});

const parallel = (ids: string[]): ChatMessage => ({
  role: "assistant",
  content: "",
  toolCalls: ids.map((id) => ({
    id,
    type: "function" as const,
    function: { name: "read_file", arguments: `{"filepath":"${id}.ts"}` },
  })),
});

const result = (id: string, text: string, recall?: string): ChatMessage => ({
  role: "tool",
  content: text,
  toolCallId: id,
  ...(recall ? { metadata: { [RESULT_ID_METADATA_KEY]: recall } } : {}),
});

function loop(rounds: number, stamped = true): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "user", content: "fix the parser" }];
  for (let i = 0; i < rounds; i++) {
    out.push(call(`c${i}`, "read_file", `{"filepath":"f${i}.ts"}`));
    out.push(
      result(`c${i}`, big(`body${i}`), stamped ? `r${i + 1}` : undefined),
    );
  }
  return out;
}

const clear = (
  messages: ChatMessage[],
  tailBudget: number,
  minChars = CLEAR_MIN_RESULT_CHARS,
) => clearOldToolResults(messages, { tokensOf, tailBudget, minChars });

describe("inPreSummaryBand", () => {
  it("is the prepare-to-force band of the configured window", () => {
    const limits = contextLimits(10_000, 1_000, "cloud");
    expect(inPreSummaryBand(limits.prepareAt - 1, limits)).toBe(false);
    expect(inPreSummaryBand(limits.prepareAt, limits)).toBe(true);
    expect(inPreSummaryBand(limits.forceAt - 1, limits)).toBe(true);
    expect(inPreSummaryBand(limits.forceAt, limits)).toBe(false);
  });
});

describe("plannedTailBudget", () => {
  it("uses the planner's share and cap", () => {
    expect(plannedTailBudget(10_000, "cloud")).toBe(1_000);
    expect(plannedTailBudget(10_000, "local")).toBe(1_500);
    expect(plannedTailBudget(1_000_000, "cloud")).toBe(65_536);
  });
});

describe("clearOldToolResults", () => {
  it("replaces older large results with a placeholder and the recall id", () => {
    const input = loop(6);
    const copy = JSON.stringify(input);
    const out = clear(input, 800);
    expect(JSON.stringify(input)).toBe(copy);
    expect(out.cleared.length).toBeGreaterThan(0);
    const first = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "c0",
    );
    expect(first?.role).toBe("tool");
    if (first?.role !== "tool") throw new Error("missing");
    expect(first.content.startsWith(CLEAR_STUB_PREFIX)).toBe(true);
    expect(first.content).toContain("recall with id r1");
    expect(first.content).not.toContain("body0");
    expect(isClearedToolResult(first)).toBe(true);
  });

  it("keeps a stamped session id rather than the position in this list", () => {
    const input = loop(6);
    (input[2] as { metadata: Record<string, unknown> }).metadata = {
      [RESULT_ID_METADATA_KEY]: "r41",
    };
    const out = clear(input, 800);
    const first = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "c0",
    );
    expect(first?.role === "tool" && first.content).toContain("id r41");
  });

  it("leaves the current tool round untouched", () => {
    const input = loop(6);
    const out = clear(input, 200);
    const last = out.messages.at(-1);
    expect(last?.role === "tool" && last.content).toContain("body5");
    expect(currentToolRoundStart(input)).toBe(input.length - 2);
  });

  it("does not clear results inside the planned verbatim tail", () => {
    const input = loop(8);
    const tailBudget = 2_500;
    const start = plannedTailStart(input, tokensOf, tailBudget);
    expect(start).toBeGreaterThan(0);
    const out = clear(input, tailBudget);
    for (let i = start; i < input.length; i++) {
      expect(out.messages[i]).toEqual(input[i]);
    }
    const clearedInsideTail = out.cleared.filter((c) => c.index >= start);
    expect(clearedInsideTail).toEqual([]);
  });

  it("does not clear a result whose call is still open", () => {
    const input: ChatMessage[] = [
      { role: "user", content: "go" },
      parallel(["a", "b"]),
      result("a", big("arrived"), "r1"),
      call("c2"),
      result("c2", big("later"), "r2"),
      call("c3"),
      result("c3", big("now"), "r3"),
    ];
    const out = clear(input, 400);
    const open = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "a",
    );
    expect(open?.role === "tool" && open.content).toContain("arrived");
    expect(out.cleared.some((c) => c.toolCallId === "a")).toBe(false);
  });

  it("does not split a parallel tool-call batch", () => {
    const input: ChatMessage[] = [
      { role: "user", content: "go" },
      parallel(["p1", "p2"]),
      result("p1", big("one"), "r1"),
      result("p2", big("two"), "r2"),
      call("n1"),
      result("n1", big("three"), "r3"),
      call("n2"),
      result("n2", big("four"), "r4"),
    ];
    // A tail that starts on the second result of the parallel batch would
    // split it; the whole batch stays.
    const out = clear(input, tokensOf(input[3]) + tokensOf(input[4]) + 50);
    const p1 = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "p1",
    );
    const p2 = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "p2",
    );
    const p1Cleared = p1?.role === "tool" && isClearedToolResult(p1);
    const p2Cleared = p2?.role === "tool" && isClearedToolResult(p2);
    expect(p1Cleared).toBe(p2Cleared);
  });

  it("does not drop the protected last user message", () => {
    const input: ChatMessage[] = [
      ...loop(5),
      { role: "user", content: "LATEST QUESTION" },
    ];
    const out = clear(input, 600);
    expect(lastProtectedUserIndex(input)).toBe(input.length - 1);
    expect(out.messages).toHaveLength(input.length);
    expect(out.messages.at(-1)).toEqual({
      role: "user",
      content: "LATEST QUESTION",
    });
    expect(out.messages.some((m) => m.role === "user")).toBe(true);
  });

  it("leaves a short result alone", () => {
    const input: ChatMessage[] = [
      { role: "user", content: "go" },
      call("s1"),
      result("s1", "short", "r1"),
      call("s2"),
      result("s2", big("later"), "r2"),
      call("s3"),
      result("s3", big("now"), "r3"),
    ];
    const out = clear(input, 400);
    const short = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "s1",
    );
    expect(short?.role === "tool" && short.content).toBe("short");
  });

  it("is idempotent and does not rewrite an already cleared result", () => {
    const input = loop(6);
    const first = clear(input, 800);
    const second = clear(first.messages, 800);
    expect(second.messages).toEqual(first.messages);
    expect(second.cleared).toEqual([]);
  });

  it("keeps rule notes that rode on the result", () => {
    const note = '<rule name="x">\nkeep me\n</rule>';
    const input: ChatMessage[] = [
      { role: "user", content: "go" },
      call("r1"),
      result("r1", `${big("file")}\n\n${note}`, "r1"),
      call("r2"),
      result("r2", big("later"), "r2"),
      call("r3"),
      result("r3", big("now"), "r3"),
    ];
    const out = clear(input, 400);
    const cleared = out.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "r1",
    );
    expect(cleared?.role === "tool" && cleared.content).toContain(note);
  });

  it("starts the planned tail after a summary the same way the planner does", () => {
    const input: ChatMessage[] = [
      { role: "user", content: SUMMARY_MESSAGE_PREFIX + "earlier work" },
      ...loop(6).slice(1),
    ];
    const start = plannedTailStart(input, tokensOf, 1_200);
    expect(start).toBeGreaterThan(0);
    const out = clear(input, 1_200);
    expect(out.messages[0]).toEqual(input[0]);
    for (let i = start; i < input.length; i++) {
      expect(out.messages[i].role).toBe(input[i].role);
      if (input[i].role === "tool") {
        expect(
          out.messages[i].role === "tool" &&
            (out.messages[i] as { content: string }).content,
        ).toBe((input[i] as { content: string }).content);
      }
    }
  });
});

describe("withFallbackResultIds", () => {
  it("fills rN only when the request builder left the id off", () => {
    const stamped = withFallbackResultIds(loop(2, true));
    expect(stamped[2].metadata?.[RESULT_ID_METADATA_KEY]).toBe("r1");
    const filled = withFallbackResultIds(loop(2, false));
    expect(filled[2].metadata?.[RESULT_ID_METADATA_KEY]).toBe("r1");
    expect(filled[4].metadata?.[RESULT_ID_METADATA_KEY]).toBe("r2");
  });

  it("does not invent rN after a summary, when request order is not session order", () => {
    const input: ChatMessage[] = [
      { role: "user", content: SUMMARY_MESSAGE_PREFIX + "earlier work" },
      ...loop(2, false).slice(1),
    ];
    const filled = withFallbackResultIds(input);
    expect(filled[2].metadata?.[RESULT_ID_METADATA_KEY]).toBeUndefined();
    const out = clear(filled, 200);
    expect(out.cleared).toEqual([]);
  });
});
