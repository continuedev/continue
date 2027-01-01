import { describe, expect, it } from "vitest";
import {
  COMPACTION_STATE_NOTICE,
  isSummaryMessage,
  SUMMARY_MESSAGE_PREFIX,
  summaryMessageText,
} from "./summaryMessage";

describe("summaryMessageText", () => {
  it("puts the compaction-state notice on the summary message", () => {
    const text = summaryMessageText("The work so far.");
    expect(text.startsWith(SUMMARY_MESSAGE_PREFIX)).toBe(true);
    expect(text).toContain("The work so far.");
    expect(text).toContain(COMPACTION_STATE_NOTICE);
    expect(text).toContain("verbatim");
    expect(text).toContain(
      "Standing constraints and the task list were sent again",
    );
    expect(text).toContain("recall / search_history");
    expect(text).not.toMatch(/\/btw/i);
    expect(isSummaryMessage({ role: "user", content: text })).toBe(true);
  });
});
