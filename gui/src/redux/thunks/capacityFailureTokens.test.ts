import { describe, expect, it, afterEach } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import {
  noteCompiledPromptTokens,
  resetCompiledPromptTokens,
} from "../../util/lastCompiledPrompt";
import { capacityFailureTokens } from "./capacityRecovery";

afterEach(() => {
  resetCompiledPromptTokens();
});

describe("capacityFailureTokens", () => {
  it("uses the count the server named", () => {
    const state = getEmptyRootState();
    state.session.id = "s1";
    expect(
      capacityFailureTokens(
        state,
        "the KV pool had no room at 625000 positions",
      ),
    ).toBe(625000);
  });

  it("uses core's compiled prompt count plus the streamed reply", () => {
    const state = getEmptyRootState();
    state.session.id = "s1";
    state.session.history = [
      {
        message: { id: "a0", role: "assistant", content: "abcd".repeat(10) },
        contextItems: [],
      },
    ] as any;
    noteCompiledPromptTokens("s1", 12_000);
    expect(capacityFailureTokens(state)).toBe(12_000 + 10);
  });
});
