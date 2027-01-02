import { describe, expect, it } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import { selectTurnBusy } from "./turnWaits";

describe("selectTurnBusy", () => {
  it("is false when the session is idle", () => {
    const state = getEmptyRootState();
    state.session.id = "s-idle";
    state.session.isStreaming = false;
    expect(selectTurnBusy(state)).toBe(false);
  });

  it("is true while a reply streams, a request is prepared, or a local retry waits", () => {
    const streaming = getEmptyRootState();
    streaming.session.isStreaming = true;
    expect(selectTurnBusy(streaming)).toBe(true);

    const preparing = getEmptyRootState();
    preparing.session.preparing = { since: 1 };
    expect(selectTurnBusy(preparing)).toBe(true);

    const retrying = getEmptyRootState();
    retrying.session.retryNotice = {
      attempt: 1,
      of: 3,
      reason: "server overloaded",
      waitMs: 10,
      deadline: 10,
      local: true,
    };
    expect(selectTurnBusy(retrying)).toBe(true);
  });

  it("is true while a tool is still calling after the reply ended", () => {
    const calling = getEmptyRootState();
    calling.session.isStreaming = false;
    calling.session.history = [
      {
        message: { id: "a1", role: "assistant", content: "" },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: "t1",
            status: "calling",
            parsedArgs: {},
            toolCall: {
              id: "t1",
              type: "function",
              function: { name: "read_file", arguments: "{}" },
            },
          },
        ],
      } as any,
    ];
    expect(selectTurnBusy(calling)).toBe(true);
  });

  it("is false while a tool is waiting for approval after the reply ended", () => {
    const waiting = getEmptyRootState();
    waiting.session.isStreaming = false;
    waiting.session.history = [
      {
        message: { id: "a1", role: "assistant", content: "" },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: "t1",
            status: "generated",
            parsedArgs: {},
            toolCall: {
              id: "t1",
              type: "function",
              function: { name: "read_file", arguments: "{}" },
            },
          },
        ],
      } as any,
    ];
    expect(selectTurnBusy(waiting)).toBe(false);
  });
});
