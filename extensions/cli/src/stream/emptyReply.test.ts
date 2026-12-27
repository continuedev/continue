import { describe, expect, it, vi } from "vitest";

import {
  emptyReplyMessage,
  repliedToToolResult,
  retryEmptyReply,
  shouldRetryEmptyReply,
} from "./emptyReply.js";

vi.mock("../util/logger.js", () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const user = { message: { role: "user" } };
const called = {
  message: { role: "assistant" },
  toolCallStates: [{ toolCallId: "a" }],
};
const answered = { message: { role: "assistant" } };

describe("an empty reply after a tool result", () => {
  it("knows a request that answered a tool result", () => {
    expect(repliedToToolResult([user, called])).toBe(true);
    expect(repliedToToolResult([user])).toBe(false);
    expect(repliedToToolResult([user, called, answered])).toBe(false);
    // A steer delivered after the results: the request still ends with them
    expect(repliedToToolResult([user, called, user])).toBe(true);
    // A new message after a finished turn is not
    expect(repliedToToolResult([user, called, answered, user])).toBe(false);
    expect(repliedToToolResult([user, user])).toBe(false);
    expect(repliedToToolResult([])).toBe(false);
  });

  it("looks past a notice shown in the chat, which the model never sees", () => {
    const notice = { message: { role: "system" } };
    expect(repliedToToolResult([user, called, notice])).toBe(true);
    expect(repliedToToolResult([user, called, notice, notice])).toBe(true);
    expect(repliedToToolResult([user, called, notice, user])).toBe(true);
    expect(repliedToToolResult([user, called, user, notice])).toBe(true);
    expect(repliedToToolResult([user, called, answered, notice])).toBe(false);
    expect(repliedToToolResult([notice])).toBe(false);
  });

  it("is asked for once more", () => {
    const base = {
      content: "  \n",
      toolCalls: 0,
      history: [user, called],
      alreadyRetried: false,
    };
    expect(shouldRetryEmptyReply(base)).toBe(true);
    expect(shouldRetryEmptyReply({ ...base, finishReason: "stop" })).toBe(true);
    expect(shouldRetryEmptyReply({ ...base, alreadyRetried: true })).toBe(
      false,
    );
  });

  it("is not asked for again after a limit or a filter", () => {
    for (const finishReason of ["length", "content_filter", "refusal"]) {
      expect(
        shouldRetryEmptyReply({
          content: "",
          toolCalls: 0,
          finishReason,
          history: [user, called],
          alreadyRetried: false,
        }),
      ).toBe(false);
    }
  });

  it("leaves a reply with text or a tool call, and a first answer, alone", () => {
    const base = {
      content: "",
      toolCalls: 0,
      history: [user, called],
      alreadyRetried: false,
    };
    expect(shouldRetryEmptyReply({ ...base, content: "Done." })).toBe(false);
    expect(shouldRetryEmptyReply({ ...base, toolCalls: 1 })).toBe(false);
    expect(shouldRetryEmptyReply({ ...base, history: [user] })).toBe(false);
  });
});

describe("retryEmptyReply", () => {
  const input = {
    content: "",
    toolCalls: 0,
    finishReason: "stop",
    history: [user, called],
    skip: false,
  };

  it("retries once, then says the turn ended on nothing", () => {
    const state = { retried: false };
    const onStatusMessage = vi.fn();
    expect(retryEmptyReply(state, { ...input, onStatusMessage })).toBe(true);
    expect(onStatusMessage).not.toHaveBeenCalled();
    expect(retryEmptyReply(state, { ...input, onStatusMessage })).toBe(false);
    expect(onStatusMessage).toHaveBeenCalledWith(emptyReplyMessage("stop"));
  });

  it("may retry again once a reply with a tool call came between", () => {
    const state = { retried: false };
    expect(retryEmptyReply(state, input)).toBe(true);
    expect(retryEmptyReply(state, { ...input, toolCalls: 1 })).toBe(false);
    expect(retryEmptyReply(state, input)).toBe(true);
  });

  it("says nothing more when the output limit already did", () => {
    const onStatusMessage = vi.fn();
    expect(
      retryEmptyReply(
        { retried: false },
        { ...input, finishReason: "length", onStatusMessage },
      ),
    ).toBe(false);
    expect(onStatusMessage).not.toHaveBeenCalled();
  });

  it("says nothing more for any output-limit stop, in any letter case", () => {
    for (const finishReason of ["length", "max_tokens", "MAX_TOKENS"]) {
      const onStatusMessage = vi.fn();
      expect(
        retryEmptyReply(
          { retried: false },
          { ...input, finishReason, history: [user], onStatusMessage },
        ),
      ).toBe(false);
      expect(onStatusMessage).not.toHaveBeenCalled();
    }
  });

  it("tells the person when the answer to their own message is empty", () => {
    const onStatusMessage = vi.fn();
    expect(
      retryEmptyReply(
        { retried: false },
        { ...input, history: [user], onStatusMessage },
      ),
    ).toBe(false);
    expect(onStatusMessage).toHaveBeenCalledWith(emptyReplyMessage("stop"));
  });

  it("stays out of a compaction request and a Loop run", () => {
    const onStatusMessage = vi.fn();
    expect(
      retryEmptyReply(
        { retried: false },
        { ...input, skip: true, onStatusMessage },
      ),
    ).toBe(false);
    expect(onStatusMessage).not.toHaveBeenCalled();
  });
});

describe("an empty reply whose stop was explained", () => {
  it("is not followed by the advice to ask again", () => {
    const onStatusMessage = vi.fn();
    retryEmptyReply(
      { retried: false },
      {
        content: "",
        toolCalls: 0,
        finishReason: "content_filter",
        stopDetail: "Gemini held the reply back.",
        history: [user],
        skip: false,
        onStatusMessage,
      },
    );
    expect(onStatusMessage).not.toHaveBeenCalled();
  });
});
