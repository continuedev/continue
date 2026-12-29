// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import dotenv from "dotenv";
import { AnthropicApi } from "./apis/Anthropic.js";
import { GeminiApi } from "./apis/Gemini.js";
import { LlamaCppApi } from "./apis/LlamaCpp.js";
import { MockApi } from "./apis/Mock.js";
import { OpenAIApi } from "./apis/OpenAI.js";
import { BaseLlmApi } from "./apis/base.js";
import { LLMConfig } from "./types.js";

dotenv.config();

export function constructLlmApi(config: LLMConfig): BaseLlmApi | undefined {
  switch (config.provider) {
    case "openai":
      return new OpenAIApi(config);
    case "anthropic":
      return new AnthropicApi(config);
    case "gemini":
      return new GeminiApi(config);
    case "llama.cpp":
      return new LlamaCppApi({
        ...config,
        apiBase: config.apiBase ?? "http://127.0.0.1:8080/v1/",
      });
    case "mock":
      return new MockApi();
    default:
      return undefined;
  }
}

export {
  type ChatCompletion,
  type ChatCompletionChunk,
  type ChatCompletionCreateParams,
  type ChatCompletionCreateParamsNonStreaming,
  type ChatCompletionCreateParamsStreaming,
  type Completion,
  type CompletionCreateParams,
  type CompletionCreateParamsNonStreaming,
  type CompletionCreateParamsStreaming,
} from "openai/resources/index";

// export
export type { BaseLlmApi } from "./apis/base.js";
export type { LLMConfig } from "./types.js";

export {
  addCacheControlToLastTwoUserMessages,
  getAnthropicErrorMessage,
  getAnthropicHeaders,
  getAnthropicMediaTypeFromDataUrl,
} from "./apis/AnthropicUtils.js";

export { extractBase64FromDataUrl, parseDataUrl } from "./util/url.js";
