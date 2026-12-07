import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class OutrCore extends OpenAI {
  static providerName = "outrcore";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.outrcore.com/v1/",
    model: "qwen/qwen3.8-27b",
    useLegacyCompletionsEndpoint: false,
  };
}

export default OutrCore;
