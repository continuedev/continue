import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class XiuAI extends OpenAI {
  static providerName = "xiuai";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://router-api.xiu.ai/v1/",
    model: "claude-sonnet-4-6",
    useLegacyCompletionsEndpoint: false,
  };
}

export default XiuAI;
