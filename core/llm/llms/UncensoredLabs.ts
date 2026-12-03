import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class UncensoredLabs extends OpenAI {
  static providerName = "uncensoredlabs";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://uncensoredlabs.dev/v1/",
    model: "deepseek-v4.1-flash-1017-abliterated",
    useLegacyCompletionsEndpoint: false,
  };
}

export default UncensoredLabs;
