import { LLMOptions } from "../../index.js";

import OpenAI from "./OpenAI.js";

class Malibu extends OpenAI {
  static providerName = "malibu";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.malibu.tech/v1/",
    model: "deepseek/deepseek-v4.1-flash",
  };
}

export default Malibu;
