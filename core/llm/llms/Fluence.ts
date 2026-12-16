import { LLMOptions } from "../../index.js";
import { osModelsEditPrompt } from "../templates/edit.js";

import OpenAI from "./OpenAI.js";

class Fluence extends OpenAI {
  static providerName = "fluence";

  protected supportsReasoningField = true;
  protected supportsReasoningDetailsField = true;

  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.fluence.cloud/v1/",
    model: "anthropic/claude-sonnet-4.6",
    promptTemplates: {
      edit: osModelsEditPrompt,
    },
    useLegacyCompletionsEndpoint: false,
  };

  async listModels(): Promise<string[]> {
    const response = await this.fetch(this._getEndpoint("models"), {
      method: "GET",
      headers: this._getHeaders(),
    });

    if (!response.ok) {
      throw new Error(
        `Failed to list Fluence models: ${response.status} ${response.statusText}`,
      );
    }

    const data = await response.json();
    const models = Array.isArray(data) ? data : (data.data ?? []);
    return models
      .filter((m: any) => typeof m?.id === "string" && m.id.length > 0)
      .map((m: any) => m.id);
  }
}

export default Fluence;
