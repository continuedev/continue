import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class SpicyAPI extends OpenAI {
  static providerName = "spicyapi";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.spicyapi.ai/v1/",
    model: "deepseek/v4.1-flash/chat",
    useLegacyCompletionsEndpoint: false,
  };
}

export default SpicyAPI;
