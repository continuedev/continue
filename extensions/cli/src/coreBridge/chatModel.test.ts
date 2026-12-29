// File name: chatModel.test.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の読み取り token 制限に渡すモデル情報の組み立て。
 * ModelService はテストでは未初期化の為、純粋関数側と null 化を確認する。
 */
import type { ModelConfig } from "@continuedev/config-yaml";

import { getCliChatModelInfo, toReadTokenLimitModel } from "./chatModel.js";

function makeModelConfig(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    name: "GPT display",
    model: "gpt-4o",
    provider: "openai",
    ...overrides,
  };
}

describe("toReadTokenLimitModel", () => {
  it("uses the model slug for tokenizer selection", () => {
    const info = toReadTokenLimitModel(makeModelConfig());
    expect(info.title).toBe("gpt-4o");
  });

  it("falls back to the display name when the slug is missing", () => {
    const info = toReadTokenLimitModel({ ...makeModelConfig(), model: "" });
    expect(info.title).toBe("GPT display");
  });

  it("reads contextLength from defaultCompletionOptions", () => {
    const info = toReadTokenLimitModel(
      makeModelConfig({
        defaultCompletionOptions: { contextLength: 8192 },
      }),
    );
    expect(info.contextLength).toBe(8192);
  });

  it("falls back to the default context length when unset", () => {
    const info = toReadTokenLimitModel(makeModelConfig());
    expect(info.contextLength).toBeGreaterThan(0);
  });
});

describe("getCliChatModelInfo", () => {
  it("returns null while ModelService is uninitialized", () => {
    expect(getCliChatModelInfo()).toBeNull();
  });
});
