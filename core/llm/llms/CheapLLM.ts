import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

/**
 * CheapLLM (cheapllm.shop) serves DeepSeek and Qwen models through an
 * OpenAI-compatible Chat Completions API.
 *
 * Docs: https://cheapllm.shop/docs
 */
class CheapLLM extends OpenAI {
  static providerName = "cheapllm";

  // Streaming responses include `reasoning_content` (and `reasoning`); non-streaming
  // responses use `message.reasoning_content`.
  protected supportsReasoningField = true;
  protected supportsReasoningDetailsField = false;
  protected supportsReasoningContentField = true;

  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://cheapllm.shop/v1/",
    model: "deepseek-v4.1-flash-1017",
    useLegacyCompletionsEndpoint: false,
  };
}

export default CheapLLM;
