import type { ModelDescription } from "core";
import { countModelTokens } from "core/llm/contextBreakdown";
import { describe, expect, it, vi } from "vitest";
import { getEmptyRootState } from "../util/test/mockStore";
import type { RootState } from "../redux/store";
import { currentCompactionPlan } from "../redux/thunks/prepareCompaction";
import { compactionEstimateFor } from "./useCompactionEstimate";

vi.mock("../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const strata: ModelDescription = {
  title: "Qwen on Strata",
  model: "qwen3-coder",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8086/v1",
  contextLength: 100_000,
};

function stateWithPlan(): RootState {
  const state = getEmptyRootState();
  state.session.id = "s1";
  state.session.mode = "chat";
  state.session.history = Array.from({ length: 10 }, (_, t) => [
    {
      message: {
        id: `u${t}`,
        role: "user",
        content: `${t} ${"x".repeat(14_400)}`,
      },
      contextItems: [],
    },
    {
      message: {
        id: `a${t}`,
        role: "assistant",
        content: `${t} ${"a".repeat(14_400)}`,
      },
      contextItems: [],
    },
  ]).flat() as any;
  state.config.config = {
    ...state.config.config,
    selectedModelByRole: {
      ...state.config.config.selectedModelByRole,
      chat: strata,
    },
  };
  return state;
}

describe("compactionEstimateFor", () => {
  it("sizes a ready summary with the model tokenizer", () => {
    const state = stateWithPlan();
    const plan = currentCompactionPlan(state)!;
    const summary = "a1b2c3d4e5f67890".repeat(40);
    state.session.compactionPlan = plan;
    state.session.preparedCompaction = {
      sessionId: "s1",
      planId: plan.id,
      spanStart: plan.spanStart,
      spanEnd: plan.spanEnd,
      status: "ready",
      summary,
    };
    const view = compactionEstimateFor(state, {
      speeds: { prefillTokS: 1000, decodeTokS: 50 },
      now: Date.now(),
    })!;
    expect(view.prepared).toBe(true);
    expect(view.estimate.summaryTokens).toBe(
      countModelTokens(summary, strata.model),
    );
    expect(view.estimate.summaryTokens).toBeGreaterThan(
      Math.ceil(summary.length / 4),
    );
  });
});
