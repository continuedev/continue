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
});
