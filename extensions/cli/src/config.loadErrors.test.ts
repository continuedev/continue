import { describe, expect, it } from "vitest";

import { createLlmApi, getLlmApi } from "./config.js";

const assistant = (model: Record<string, unknown>) =>
  ({ name: "a", version: "1", models: [model] }) as any;

describe("a model that cannot start", () => {
  it("names the model, the provider and what to change", () => {
    const model = { name: "Mine", provider: "bedrok", model: "m" };
    expect(() => getLlmApi(assistant(model), null)).toThrow(
      /Mine.*bedrok.*provider:/s,
    );
  });

  it("does not send an unresolved secret reference as the key", () => {
    const model = {
      name: "Mine",
      provider: "openai",
      model: "m",
      apiKey: "${{ secrets.MY_KEY }}",
    };
    expect(() => createLlmApi(model as any, null)).toThrow(
      /Mine.*MY_KEY.*\.env/s,
    );
  });
});
