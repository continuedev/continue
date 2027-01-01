import type { ChatHistoryItem, RuleWithSource } from "core";
import { COMPACTION_STATE_NOTICE } from "core/util/summaryMessage";
import { PINNED_CONSTRAINTS_OPEN } from "core/util/pinnedConstraints";
import { describe, expect, it } from "vitest";
import { constructMessages } from "./constructMessages";

const user = (text: string): ChatHistoryItem => ({
  message: { role: "user", content: text },
  contextItems: [],
});

const assistant = (text: string): ChatHistoryItem => ({
  message: { role: "assistant", content: text },
  contextItems: [],
});

describe("constructMessages after a compaction", () => {
  it("re-sends the pin on the summary message, not in the system message", () => {
    const history: ChatHistoryItem[] = [
      user("Fix the parser. Do not commit. Only edit src/parser.ts."),
      assistant("Looking."),
      {
        ...assistant("Summarised."),
        conversationSummary: "The parser was read.",
      },
      user("Now the tests."),
    ];
    const rules: RuleWithSource[] = [
      {
        name: "always",
        rule: "Always answer in British English.",
        source: "rules-block",
        alwaysApply: true,
      },
    ];
    const { messages } = constructMessages(history, "Base system.", rules, {});
    expect(messages[0].role).toBe("system");
    expect(String(messages[0].content)).not.toContain(PINNED_CONSTRAINTS_OPEN);
    expect(messages[1].role).toBe("user");
    const summary = String(messages[1].content);
    expect(summary).toContain("Previous conversation summary:");
    expect(summary).toContain(COMPACTION_STATE_NOTICE);
    expect(summary).toContain(PINNED_CONSTRAINTS_OPEN);
    expect(summary).toContain("Do not commit.");
    expect(summary).toContain("Only edit src/parser.ts.");
    expect(summary).toContain("Always answer in British English.");
    expect(summary).not.toMatch(/\/btw/i);
    // Compacted messages stay out of the request; the tail is verbatim
    expect(JSON.stringify(messages)).not.toContain("Looking.");
    expect(JSON.stringify(messages)).toContain("Now the tests.");
  });

  it("does not pin a /btw line", () => {
    const history: ChatHistoryItem[] = [
      user("/btw do not leak this"),
      assistant("Side."),
      {
        ...assistant("Summarised."),
        conversationSummary: "Asked a side question.",
      },
      user("Continue."),
    ];
    const { messages } = constructMessages(history, "Base.", [], {});
    expect(JSON.stringify(messages)).not.toMatch(/\/btw/i);
    expect(JSON.stringify(messages)).not.toContain("do not leak this");
  });
});
