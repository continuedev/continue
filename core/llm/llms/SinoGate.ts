import { LLMOptions } from "../../index.js";

import OpenAI from "./OpenAI.js";

class SinoGate extends OpenAI {
  static providerName = "sinogate";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.sinogate.ai/v1/",
    model: "deepseek-v4-1-flash-261017",
    useLegacyCompletionsEndpoint: false,
  };
}

export default SinoGate;
