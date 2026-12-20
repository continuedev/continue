import { describe, expect, it } from "vitest";
import { constructLlmApi } from "../index.js";
import { OpenAIApi } from "./OpenAI.js";

describe("CLōD OpenAI adapter", () => {
  it("constructs an OpenAIApi pointing at https://api.clod.io/v1/", () => {
    const api = constructLlmApi({
      provider: "clod",
      apiKey: "test-key",
    });
    expect(api).toBeInstanceOf(OpenAIApi);
    expect((api as OpenAIApi).openai.baseURL).toBe("https://api.clod.io/v1/");
  });

  it("allows overriding apiBase for custom endpoints", () => {
    const api = constructLlmApi({
      provider: "clod",
      apiKey: "test-key",
      apiBase: "https://custom.clod.io/v1/",
    });
    expect(api).toBeInstanceOf(OpenAIApi);
    expect((api as OpenAIApi).openai.baseURL).toBe(
      "https://custom.clod.io/v1/",
    );
  });
});
