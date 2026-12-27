import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class GetAPI extends OpenAI {
  static providerName = "getapi";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.getapi.pro/v1/",
    model: "openai/gpt-6.3-astra",
    useLegacyCompletionsEndpoint: false,
  };
}

export default GetAPI;
