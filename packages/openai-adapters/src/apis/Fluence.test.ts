import { describe, expect, it } from "vitest";

import { constructLlmApi } from "../index.js";
import { OpenAIApi } from "./OpenAI.js";

describe("Fluence openai-adapters integration", () => {
  it("constructs an OpenAIApi with default Fluence apiBase", () => {
    const api = constructLlmApi({
      provider: "fluence",
      apiKey: "fl-test-key",
    });
    expect(api).toBeInstanceOf(OpenAIApi);
    expect((api as OpenAIApi).apiBase).toBe("https://api.fluence.cloud/v1/");
  });

  it("honors a custom apiBase for Fluence", () => {
    const api = constructLlmApi({
      provider: "fluence",
      apiKey: "fl-test-key",
      apiBase: "https://custom.fluence.example/v1/",
    });
    expect(api).toBeInstanceOf(OpenAIApi);
    expect((api as OpenAIApi).apiBase).toBe(
      "https://custom.fluence.example/v1/",
    );
  });
});
