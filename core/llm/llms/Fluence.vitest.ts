import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchModels } from "../fetchModels";
import Fluence from "./Fluence";
import { LLMClasses, llmFromProviderAndOptions } from "./index";

describe("Fluence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should have correct provider name", () => {
    expect(Fluence.providerName).toBe("fluence");
  });

  it("should have correct default options", () => {
    expect(Fluence.defaultOptions.apiBase).toBe(
      "https://api.fluence.cloud/v1/",
    );
    expect(Fluence.defaultOptions.model).toBe("anthropic/claude-sonnet-4.6");
    expect(Fluence.defaultOptions.useLegacyCompletionsEndpoint).toBe(false);
  });

  it("should be registered in LLMClasses", () => {
    expect(LLMClasses).toContain(Fluence);
    const llm = llmFromProviderAndOptions("fluence", {
      model: "anthropic/claude-sonnet-4.6",
    });
    expect(llm).toBeInstanceOf(Fluence);
  });

  it("should support reasoning fields", () => {
    const fluence = new Fluence({
      model: "anthropic/claude-sonnet-4.6",
    });

    expect(fluence["supportsReasoningField"]).toBe(true);
    expect(fluence["supportsReasoningDetailsField"]).toBe(true);
  });

  it("should list models dynamically from GET /v1/models without an API key", async () => {
    const fluence = new Fluence({
      model: "anthropic/claude-sonnet-4.6",
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          object: "list",
          data: [
            { id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6" },
            { id: "openai/gpt-5.4", name: "GPT-5.4" },
            { id: "" },
            { name: "missing-id" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    (fluence as any).fetch = mockFetch;

    const models = await fluence.listModels();

    expect(models).toEqual(["anthropic/claude-sonnet-4.6", "openai/gpt-5.4"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url.toString()).toBe("https://api.fluence.cloud/v1/models");
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("should include Bearer token and honor custom apiBase in listModels", async () => {
    const fluence = new Fluence({
      model: "openai/gpt-5.4",
      apiKey: "fl-test-key",
      apiBase: "https://custom.fluence.example/v1",
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: "deepseek/deepseek-v3.2" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    (fluence as any).fetch = mockFetch;

    const models = await fluence.listModels();

    expect(models).toEqual(["deepseek/deepseek-v3.2"]);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url.toString()).toBe("https://custom.fluence.example/v1/models");
    expect(init.headers.Authorization).toBe("Bearer fl-test-key");
  });

  it("should throw when listModels returns a non-OK status", async () => {
    const fluence = new Fluence({
      model: "anthropic/claude-sonnet-4.6",
    });

    (fluence as any).fetch = vi.fn().mockResolvedValue(
      new Response("Service Unavailable", {
        status: 503,
        statusText: "Service Unavailable",
      }),
    );

    await expect(fluence.listModels()).rejects.toThrow(
      "Failed to list Fluence models: 503 Service Unavailable",
    );
  });

  it("should fetch model metadata via fetchModels('fluence')", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: "anthropic/claude-sonnet-4.6",
              name: "Anthropic: Claude Sonnet 4.6",
              context_length: 1000000,
              max_output_tokens: 128000,
              tools: true,
            },
            {
              id: "qwen/qwen3-coder",
              context_length: 262144,
              max_output_tokens: 65536,
              tools: false,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const fetched = await fetchModels("fluence");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0].toString()).toBe(
      "https://api.fluence.cloud/v1/models",
    );
    expect(fetched).toEqual([
      {
        name: "Anthropic: Claude Sonnet 4.6",
        modelId: "anthropic/claude-sonnet-4.6",
        icon: "fluence.svg",
        contextLength: 1000000,
        maxTokens: 128000,
        supportsTools: true,
      },
      {
        name: "qwen/qwen3-coder",
        modelId: "qwen/qwen3-coder",
        icon: "fluence.svg",
        contextLength: 262144,
        maxTokens: 65536,
        supportsTools: false,
      },
    ]);
  });
});
