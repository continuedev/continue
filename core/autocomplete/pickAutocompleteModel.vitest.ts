import { describe, expect, it } from "vitest";

import MockLLM from "../llm/llms/Mock";
import { pickAutocompleteModel } from "./pickAutocompleteModel";

function model(
  title: string,
  name: string,
  autocompleteOptions?: { debounceDelay: number },
) {
  return new MockLLM({
    title,
    model: name,
    autocompleteOptions,
  });
}

describe("pickAutocompleteModel", () => {
  const llama = model("Llama 3.1 8B", "llama3.1:8b");
  const qwen = model("Qwen2.5-Coder 1.5B", "qwen2.5-coder:1.5b-base", {
    debounceDelay: 250,
  });
  const llamaAutocomplete = model("llama3.1:8b", "llama3.1:8b");

  it("keeps a dedicated autocomplete model that is already selected", () => {
    expect(
      pickAutocompleteModel(qwen, {
        modelsByRole: {
          autocomplete: [qwen, llamaAutocomplete],
          chat: [llama, llamaAutocomplete],
        },
      } as any),
    ).toBe(qwen);
  });

  it("uses the dedicated autocomplete model when the chat model is selected for Tab", () => {
    expect(
      pickAutocompleteModel(llamaAutocomplete, {
        modelsByRole: {
          autocomplete: [qwen, llamaAutocomplete],
          chat: [llama, llamaAutocomplete],
        },
      } as any),
    ).toBe(qwen);
  });

  it("keeps the chat model when it is the only autocomplete model", () => {
    expect(
      pickAutocompleteModel(llama, {
        modelsByRole: {
          autocomplete: [llama],
          chat: [llama],
        },
      } as any),
    ).toBe(llama);
  });

  it("does not invent a model when autocomplete is turned off", () => {
    expect(
      pickAutocompleteModel(undefined, {
        modelsByRole: {
          autocomplete: [qwen],
          chat: [llama],
        },
      } as any),
    ).toBeUndefined();
  });
});
