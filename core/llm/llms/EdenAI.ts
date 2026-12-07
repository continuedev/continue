import { LLMOptions } from "../../index.js";
import { osModelsEditPrompt } from "../templates/edit.js";

import OpenAI from "./OpenAI.js";

/**
 * Eden AI (https://www.edenai.co) is an OpenAI-compatible aggregator that
 * provides unified access to models from many vendors (OpenAI, Anthropic,
 * Google, Mistral, DeepSeek, and more) behind a single API key. A model name
 * is the `id` that `GET /v3/models` returns, e.g. `claude-sonnet-4.5` or
 * `codestral-latest`. A second base URL, https://api.eu.edenai.run/v3, keeps
 * inference inside the EU.
 */
class EdenAI extends OpenAI {
  static providerName = "edenai";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.edenai.run/v3/",
    model: "claude-sonnet-4.5",
    promptTemplates: {
      edit: osModelsEditPrompt,
    },
    useLegacyCompletionsEndpoint: false,
  };
}

export default EdenAI;
