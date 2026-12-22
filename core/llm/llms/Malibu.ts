import { LLMOptions } from "../../index.js";

import OpenAI from "./OpenAI.js";

class Malibu extends OpenAI {
  static providerName = "malibu";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.malibu.tech/v1/",
    model: "deepseek-v4.1-flash-1214",
  };
}

export default Malibu;
