import OpenAI from "./OpenAI.js";

import type { LLMOptions } from "../../index.js";

class Orvado extends OpenAI {
  static providerName = "orvado";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://orvado.dev/v1/",
    model: "gpt-6-astra",
    useLegacyCompletionsEndpoint: false,
  };
}

export default Orvado;
