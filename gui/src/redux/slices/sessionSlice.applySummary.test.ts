import { describe, expect, it } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import { applySummaryToSession } from "./sessionSlice";

describe("applySummaryToSession", () => {
  it("throws when the index is missing", () => {
    const state = getEmptyRootState().session;
    expect(() => applySummaryToSession(state, 0, "The summary.")).toThrow(
      "No message 0 in this session to compact at",
    );
  });
});
