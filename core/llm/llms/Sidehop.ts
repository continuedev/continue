import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class Sidehop extends OpenAI {
  static providerName = "sidehop";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.sidehop.com/v1/",
    model: "glm-5.3",
    useLegacyCompletionsEndpoint: false,
  };
}

export default Sidehop;
