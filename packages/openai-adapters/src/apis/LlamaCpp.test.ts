// File name: LlamaCpp.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { ChatCompletionCreateParams } from "openai/resources/index";
import { describe, expect, it } from "vitest";

import { LlamaCppApi } from "./LlamaCpp.js";

const api = new LlamaCppApi({
  provider: "llama.cpp",
  apiKey: "test-key",
});

type WithTemplateKwargs = ChatCompletionCreateParams & {
  reasoning_effort?: string | null;
  chat_template_kwargs?: {
    enable_thinking: boolean;
    reasoning_effort?: string;
  };
};

function baseBody(
  overrides: Partial<ChatCompletionCreateParams> = {},
): ChatCompletionCreateParams {
  return {
    model: "test-model",
    messages: [{ role: "user", content: "hello" }],
    ...overrides,
  } as ChatCompletionCreateParams;
}

describe("LlamaCppApi", () => {
  describe("modifyChatBody chat_template_kwargs", () => {
    it("does not send chat_template_kwargs when reasoning_effort is unset", () => {
      const body = api.modifyChatBody(baseBody()) as WithTemplateKwargs;
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.chat_template_kwargs).toBeUndefined();
    });

    it('sends enable_thinking: false and drops reasoning_effort for "none"', () => {
      const body = api.modifyChatBody(
        baseBody({
          reasoning_effort: "none",
        } as ChatCompletionCreateParams),
      ) as WithTemplateKwargs;
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    });

    it("sends enable_thinking: true with reasoning_effort for a strength", () => {
      const body = api.modifyChatBody(
        baseBody({
          reasoning_effort: "low",
        } as ChatCompletionCreateParams),
      ) as WithTemplateKwargs;
      expect(body.reasoning_effort).toBe("low");
      expect(body.chat_template_kwargs).toEqual({
        enable_thinking: true,
        reasoning_effort: "low",
      });
    });
  });
});
