import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class ChaseLux extends OpenAI {
  static providerName = "chaselux";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://chaselux.com/v1/",
    model: "claude-opus-5",
    useLegacyCompletionsEndpoint: false,
  };
}

export default ChaseLux;
