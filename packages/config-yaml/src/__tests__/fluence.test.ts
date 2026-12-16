import { parseConfigYaml, validateConfigYaml } from "../index.js";

describe("Fluence provider config.yaml validation", () => {
  it("parses and validates a Fluence model config", () => {
    const yaml = `
name: Fluence Config
version: 0.0.1
schema: v1
models:
  - name: Claude Sonnet 4.6 (Fluence)
    provider: fluence
    model: anthropic/claude-sonnet-4.6
    apiKey: fl-test-key
    roles:
      - chat
      - edit
      - apply
    capabilities:
      - tool_use
      - image_input
    defaultCompletionOptions:
      contextLength: 1000000
      maxTokens: 128000
`;
    const parsed = parseConfigYaml(yaml);
    const errors = validateConfigYaml(parsed);

    expect(errors).toEqual([]);
    expect(parsed.models).toHaveLength(1);
    const model = parsed.models?.[0];
    expect(model && "provider" in model ? model.provider : undefined).toBe(
      "fluence",
    );
    expect(model && "model" in model ? model.model : undefined).toBe(
      "anthropic/claude-sonnet-4.6",
    );
  });

  it("parses and validates Fluence AUTODETECT config with custom apiBase", () => {
    const yaml = `
name: Fluence Autodetect
version: 0.0.1
schema: v1
models:
  - name: Fluence
    provider: fluence
    model: AUTODETECT
    apiBase: https://api.fluence.cloud/v1/
    apiKey: fl-test-key
`;
    const parsed = parseConfigYaml(yaml);
    const errors = validateConfigYaml(parsed);

    expect(errors).toEqual([]);
    const model = parsed.models?.[0];
    expect(model && "provider" in model ? model.provider : undefined).toBe(
      "fluence",
    );
    expect(model && "model" in model ? model.model : undefined).toBe(
      "AUTODETECT",
    );
  });
});
