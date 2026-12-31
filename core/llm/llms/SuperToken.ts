import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class SuperToken extends OpenAI {
  static providerName = "supertoken";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.supertoken.id/v1/",
    model: "st/GLM-5.3-Flash",
    useLegacyCompletionsEndpoint: false,
  };
}

export default SuperToken;
