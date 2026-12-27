import type { ModelDescription } from "core";
import { describe, expect, it } from "vitest";
import { modelFacts } from "./modelFacts";

const tablePrice = (more: Partial<ModelDescription>) =>
  modelFacts(
    {
      title: "Daybreak",
      provider: "bedrock",
      model: "openai.gpt-daybreak-blue-5.6-sol",
      ...more,
    } as ModelDescription,
    {},
  ).facts.tablePrice;

describe("the table price of a loaded Bedrock model", () => {
  it("is that of the ID its requests will send", () => {
    expect(tablePrice({})).toEqual({ input: 5.5, output: 33 });
    expect(tablePrice({ crossRegionInference: "global" })).toEqual({
      input: 5,
      output: 30,
    });
  });
});

const loaded = (provider: string, model: string) =>
  ({ title: model, provider, model }) as ModelDescription;

describe("modelFacts table price", () => {
  it.each([
    ["bedrock", "openai.gpt-5.6-sol", 5.5, 33],
    ["bedrock-mantle", "openai.gpt-5.6-sol", 5.5, 33],
    ["bedrock", "openai.gpt-daybreak-blue-5.6-sol", 5.5, 33],
    ["bedrock", "openai.gpt-6.2-sol", 2.2, 11],
    ["bedrock", "openai.gpt-6.3-astra", 8.8, 44],
  ])(
    "is the standard rate of the regional endpoint, not the long-context one: %s %s",
    (provider, model, input, output) => {
      const { facts } = modelFacts(loaded(provider, model), {});
      expect(facts.tablePrice).toEqual({ input, output });
    },
  );
});
