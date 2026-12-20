import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class Clod extends OpenAI {
  static providerName = "clod";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.clod.io/v1/",
    model: "clod/deepseek-v4p1-flash",
    useLegacyCompletionsEndpoint: false,
  };
}

export default Clod;
