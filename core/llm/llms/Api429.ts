import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class Api429 extends OpenAI {
  static providerName = "api429";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://gateway.api429.com/v1/",
    model: "claude-sonnet-5-6",
    useLegacyCompletionsEndpoint: false,
  };
}

export default Api429;
