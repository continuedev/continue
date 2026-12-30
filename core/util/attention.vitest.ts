import { describe, expect, it } from "vitest";
import {
  attentionText,
  shortChatTitle,
  type AttentionEvent,
} from "./attention";

const event = (over: Partial<AttentionEvent>): AttentionEvent => ({
  kind: "approval",
  state: "waiting",
  sessionId: "s",
  ...over,
});

describe("shortChatTitle", () => {
  it("is one line of at most 40 characters", () => {
    expect(shortChatTitle("Fix login")).toBe("Fix login");
    expect(shortChatTitle("  a\n\tb \u202e c ")).toBe("a b c");
    const long = shortChatTitle("x".repeat(200));
    expect([...long]).toHaveLength(40);
    expect(long.endsWith("…")).toBe(true);
  });

  it("names a chat with no title", () => {
    expect(shortChatTitle(" \n")).toBe("Untitled chat");
  });
});

describe("attentionText", () => {
  it("does not change for the chat on screen", () => {
    expect(attentionText(event({ action: "command" }))).toBe(
      "Continuous is waiting for your approval of a terminal command.",
    );
    expect(attentionText(event({ kind: "loop-waiting" }))).toBe(
      "The Continuous loop is waiting for you.",
    );
  });

  it("names the chat that is not on screen", () => {
    const title = "Fix login";
    const texts = (
      [
        "approval",
        "question",
        "plan",
        "loop-waiting",
        "turn-ended",
        "loop-stopped",
      ] as const
    ).map((kind) => attentionText(event({ kind, title })));
    expect(texts).toEqual([
      "The chat “Fix login” is waiting for your approval of an action.",
      "The chat “Fix login” is waiting for your answer to a question.",
      "The chat “Fix login” has a plan for you to look at.",
      "The loop in the chat “Fix login” is waiting for you.",
      "The chat “Fix login” has finished its turn.",
      "The loop in the chat “Fix login” has stopped.",
    ]);
  });
});
