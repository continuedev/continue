import { describe, expect, it } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import sessionReducer, {
  applySummaryToSession,
  newSession,
} from "./sessionSlice";

describe("applySummaryToSession", () => {
  it("throws when the index is missing", () => {
    const state = getEmptyRootState().session;
    expect(() => applySummaryToSession(state, 0, "The summary.")).toThrow(
      "No message 0 in this session to compact at",
    );
  });

  it("drops the last request fill so the meter does not keep the pre-compact count", () => {
    const state = getEmptyRootState().session;
    state.history = [
      {
        message: { id: "u1", role: "user", content: "hi" },
        contextItems: [],
      },
    ];
    state.usage = {
      promptTokens: 100,
      completionTokens: 10,
      totalCost: 0,
      lastRequest: {
        provider: "openai",
        model: "gpt-4",
        inputTokens: 100,
        outputTokens: 10,
      },
    };
    state.contextPercentage = 0.9;
    applySummaryToSession(state, 0, "The summary.");
    expect(state.usage?.lastRequest).toBeUndefined();
    expect(state.contextPercentage).toBeUndefined();
  });

  it("drops the saved last request fill when a session is loaded", () => {
    const loaded = sessionReducer(
      undefined,
      newSession({
        sessionId: "s",
        title: "t",
        workspaceDirectory: "",
        history: [],
        usage: {
          promptTokens: 100,
          completionTokens: 10,
          totalCost: 0,
          lastRequest: {
            provider: "openai",
            model: "gpt-4",
            inputTokens: 100,
            outputTokens: 10,
          },
        },
      } as any),
    );
    expect(loaded.usage?.lastRequest).toBeUndefined();
    expect(loaded.usage?.promptTokens).toBe(100);
  });
});
