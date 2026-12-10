import { describe, expect, it } from "vitest";

import {
  autodetectTemplateFunction,
  llmCanGenerateInParallel,
  modelSupportsImages,
} from "../autodetect";
import { LLMClasses } from "./index";
import OpenLux from "./OpenLux";

describe("OpenLux", () => {
  it("should have correct provider name", () => {
    expect(OpenLux.providerName).toBe("openlux");
  });

  it("should be registered as an LLM class", () => {
    expect(LLMClasses).toContain(OpenLux);
  });

  it("should have correct default options", () => {
    expect(OpenLux.defaultOptions.apiBase).toBe("https://api.openlux.ai/v1/");
    expect(OpenLux.defaultOptions.model).toBe("claude-sonnet-5-5");
    expect(OpenLux.defaultOptions.useLegacyCompletionsEndpoint).toBe(false);
  });

  it("should use the OpenLux API base by default", () => {
    const openlux = new OpenLux({ model: "gpt-6.1-sol" });

    expect(openlux.apiBase).toBe("https://api.openlux.ai/v1/");
    expect(openlux.model).toBe("gpt-6.1-sol");
  });

  it("should let users override the API base", () => {
    const openlux = new OpenLux({
      model: "gpt-6.1-sol",
      apiBase: "https://example.com/v1/",
    });

    expect(openlux.apiBase).toBe("https://example.com/v1/");
  });

  it("should send the API key as a bearer token", () => {
    const openlux = new OpenLux({ model: "gpt-6.1-sol", apiKey: "sk-test" });

    const headers = openlux["_getHeaders"]() as Record<string, string>;

    expect(headers.Authorization).toBe("Bearer sk-test");
  });

  it("should let the gateway handle chat templating", () => {
    expect(autodetectTemplateFunction("claude-sonnet-5-5", "openlux")).toBe(
      null,
    );
  });

  it("should allow image input for vision models", () => {
    expect(
      modelSupportsImages("openlux", "claude-sonnet-5-5", undefined, undefined),
    ).toBe(true);
    expect(
      modelSupportsImages("openlux", "claude-haiku-5-5", undefined, undefined),
    ).toBe(true);
  });

  it("should support parallel generation", () => {
    expect(llmCanGenerateInParallel("openlux", "deepseek-v4.1-flash")).toBe(
      true,
    );
  });
});
