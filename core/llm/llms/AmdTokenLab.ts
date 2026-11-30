import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

/**
 * AMD Token Lab: OpenAI-compatible inference on AMD Instinct GPUs,
 * available to AMD AI Developer Program members.
 *
 * @see https://notebooks.amd.com/tokenlab
 */
class AmdTokenLab extends OpenAI {
  static providerName = "amd-tokenlab";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.tokenlab.amd.com/v1/",
    model: "DeepSeek-V4.1-Flash",
    useLegacyCompletionsEndpoint: false,
  };
}

export default AmdTokenLab;
