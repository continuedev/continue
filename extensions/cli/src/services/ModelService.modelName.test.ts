// File name: ModelService.modelName.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { AssistantUnrolled, ModelConfig } from "@continuedev/config-yaml";
import { expect, test } from "vitest";

import { ModelService } from "./ModelService.js";

class TestModelService extends ModelService {
  setModelState(model: ModelConfig, assistant: AssistantUnrolled): void {
    this.setState({ model, assistant });
  }
}

test("getCurrentModelIndex matches models by their stable model identifier", () => {
  const availableModel = {
    provider: "local",
    model: "legacy-model",
    name: "",
    roles: ["chat"],
  } as ModelConfig;
  const currentModel = { ...availableModel, name: "Legacy display" };
  const assistant = {
    name: "test-assistant",
    version: "1.0.0",
    models: [availableModel],
  } as AssistantUnrolled;
  const service = new TestModelService();
  service.setModelState(currentModel, assistant);

  expect(service.getCurrentModelIndex()).toBe(0);
});

test("getModelInfo falls back to the model identifier when name is empty", () => {
  const model = {
    provider: "local",
    model: "legacy-model",
    name: "",
    roles: ["chat"],
  } as ModelConfig;
  const assistant = {
    name: "test-assistant",
    version: "1.0.0",
    models: [model],
  } as AssistantUnrolled;
  const service = new TestModelService();
  service.setModelState(model, assistant);

  expect(service.getModelInfo()).toEqual({
    provider: "local",
    name: "legacy-model",
  });
});
