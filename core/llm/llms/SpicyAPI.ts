import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class SpicyAPI extends OpenAI {
  static providerName = "spicyapi";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.spicyapi.ai/v1/",
    model: "deepseek/v4.1-flash/chat",
    useLegacyCompletionsEndpoint: false,
  };

  async listModels(): Promise<string[]> {
    // The same catalog includes image, video, and audio generation models.
    const ids = await super.listModels();
    return ids.filter((id) => id.endsWith("/chat"));
  }
}

export default SpicyAPI;
