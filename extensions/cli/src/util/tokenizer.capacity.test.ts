import { ModelConfig } from "@continuedev/config-yaml";
import { describe, expect, it, vi } from "vitest";

const limit = vi.hoisted(() => ({
  value: undefined as number | undefined,
  accepted: true,
}));
vi.mock("core/util/measuredCapacity.js", async () => {
  const actual = await vi.importActual<any>("core/util/measuredCapacity.js");
  return {
    ...actual,
    findCapacityLimit: () =>
      limit.value === undefined
        ? undefined
        : { limit: limit.value, accepted: limit.accepted },
  };
});

import { getModelContextLimit } from "./tokenizer.js";

const model = (contextLength: number) =>
  ({
    name: "Local",
    provider: "openai",
    model: "local-model",
    apiBase: "http://127.0.0.1:8088/v1",
    defaultCompletionOptions: { contextLength },
  }) as ModelConfig;

describe("the window cn plans for, with a remembered capacity limit", () => {
  it("is lowered to the limit and never raised by it", () => {
    limit.value = undefined;
    expect(getModelContextLimit(model(1_048_576))).toBe(1_048_576);
    limit.value = 562_500;
    expect(getModelContextLimit(model(1_048_576))).toBe(562_500);
    expect(getModelContextLimit(model(131_072))).toBe(131_072);
  });

  it("does not lower the window until the limit is accepted", () => {
    limit.value = 562_500;
    limit.accepted = false;
    expect(getModelContextLimit(model(1_048_576))).toBe(1_048_576);
    limit.accepted = true;
  });
});
