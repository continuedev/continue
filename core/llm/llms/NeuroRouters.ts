import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class NeuroRouters extends OpenAI {
  static providerName = "neurorouters";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://neurorouters.com/api/v1/",
    model: "google/gemini-2.5-flash-lite",
    useLegacyCompletionsEndpoint: false,
  };
}

export default NeuroRouters;
