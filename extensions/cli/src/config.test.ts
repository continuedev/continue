// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { AssistantUnrolled } from "@continuedev/config-yaml";
import type { ChatCompletionCreateParams } from "@continuedev/openai-adapters";
import { beforeEach, describe, expect, test, vi } from "vitest";

// Mock dependencies
vi.mock("./auth/workos.js");

import type { AuthConfig } from "./auth/workos.js";
import { createLlmApi, getLlmApi } from "./config.js";

describe("config", () => {
  let mockAuthConfig: AuthConfig;

  beforeEach(() => {
    vi.clearAllMocks();

    mockAuthConfig = null;
  });

  describe("getLlmApi()", () => {
    test("should throw error when models array is empty", () => {
      const assistant: AssistantUnrolled = {
        name: "test-assistant",
        version: "1.0.0",
        models: [],
      };

      expect(() => getLlmApi(assistant, mockAuthConfig)).toThrow(
        "No models found in the configured assistant",
      );
    });

    test("should throw error when no chat models available", () => {
      const assistant: AssistantUnrolled = {
        name: "test-assistant",
        version: "1.0.0",
        models: [
          {
            provider: "openai",
            model: "text-embedding-ada-002",
            name: "Ada Embeddings",
            roles: ["embed"],
          },
        ],
      };

      expect(() => getLlmApi(assistant, mockAuthConfig)).toThrow(
        "No models with the chat role found in the configured assistant",
      );
    });
  });
});

test("createLlmApi passes defaultCompletionOptions to the llama.cpp adapter so minP/topK/mirostat reach the request body", () => {
  const llmApi = createLlmApi(
    {
      provider: "llama.cpp",
      model: "qwen3-8b",
      name: "qwen3-8b",
      apiBase: "http://127.0.0.1:8080/v1/",
      defaultCompletionOptions: { minP: 0.05, topK: 20, mirostat: 2 },
    },
    null,
  );
  expect(llmApi).not.toBeNull();

  const withModify = llmApi as unknown as {
    modifyChatBody: (
      body: ChatCompletionCreateParams,
    ) => ChatCompletionCreateParams & {
      min_p?: number;
      top_k?: number;
      mirostat?: number;
    };
  };
  const body = withModify.modifyChatBody({
    model: "qwen3-8b",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  });

  expect(body.min_p).toBe(0.05);
  expect(body.top_k).toBe(20);
  expect(body.mirostat).toBe(2);
});
