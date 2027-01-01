import { reportMessage } from "core/util/boundaryReports";
import { describe, expect, it } from "vitest";
import { MCP_APP_MESSAGE_SOURCE } from "../pages/gui/ToolCallDiv/mcpAppTurnContent";
import { isLatestThought } from "./latestThought";

const user = { message: { role: "user" } };
const reply = { message: { role: "assistant" } };
const thought = (text = "hmm") => ({
  message: { role: "assistant" },
  reasoning: { text },
});

describe("isLatestThought", () => {
  it("is true for the newest thought, with or without replies after it", () => {
    expect(isLatestThought([user, thought()], 1)).toBe(true);
    expect(isLatestThought([user, thought(), reply, reply], 1)).toBe(true);
  });

  it("is false once the person writes again", () => {
    expect(isLatestThought([user, thought(), reply, user], 1)).toBe(false);
  });

  it("stays true after a boundary report, which the person did not write", () => {
    const report = { message: reportMessage([]) };
    expect(report.message.role).toBe("user");
    expect(isLatestThought([user, thought(), reply, report], 1)).toBe(true);
    expect(isLatestThought([user, thought(), report, reply], 1)).toBe(true);
    expect(isLatestThought([user, thought(), report, user], 1)).toBe(false);
  });

  it("stays true after a turn an MCP app started", () => {
    const appTurn = {
      message: { role: "user", metadata: { source: MCP_APP_MESSAGE_SOURCE } },
    };
    expect(isLatestThought([user, thought(), reply, appTurn], 1)).toBe(true);
    expect(isLatestThought([user, thought(), appTurn, thought("b")], 1)).toBe(
      false,
    );
  });

  it("is false after a user message with some other metadata", () => {
    const other = { message: { role: "user", metadata: { source: "x" } } };
    expect(isLatestThought([user, thought(), other], 1)).toBe(false);
  });

  it("is false once a newer thought exists, and true for that one", () => {
    const history = [user, thought("a"), reply, thought("b")];
    expect(isLatestThought(history, 1)).toBe(false);
    expect(isLatestThought(history, 3)).toBe(true);
  });

  it("is false for an item with no thought", () => {
    expect(isLatestThought([user, reply], 1)).toBe(false);
    expect(isLatestThought([user, thought("   ")], 1)).toBe(false);
    expect(
      isLatestThought(
        [user, { message: { role: "assistant" }, reasoning: {} }],
        1,
      ),
    ).toBe(false);
  });

  it("counts a thinking message as a thought", () => {
    const thinking = { message: { role: "thinking" } };
    const tool = { message: { role: "tool" } };
    const history = [user, thinking, reply, tool, thinking, reply];
    expect(isLatestThought(history, 1)).toBe(false);
    expect(isLatestThought(history, 4)).toBe(true);
    expect(isLatestThought([...history, user], 4)).toBe(false);
  });

  it("ignores a later item whose thought is blank", () => {
    expect(isLatestThought([user, thought("a"), thought("  ")], 1)).toBe(true);
  });

  it("is false for an index outside the history, and for an empty history", () => {
    expect(isLatestThought([], 0)).toBe(false);
    expect(isLatestThought([user], 5)).toBe(false);
    expect(isLatestThought([user], -1)).toBe(false);
  });
});
