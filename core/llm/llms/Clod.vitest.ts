import { describe, expect, test, vi } from "vitest";

vi.mock("sqlite3", () => ({
  default: {
    verbose: () => ({
      Database: class {},
    }),
  },
}));

import { modelSupportsImages } from "../autodetect";
import Clod from "./Clod";

describe("Clod", () => {
  test("should expose providerName and default options", () => {
    expect(Clod.providerName).toBe("clod");
    expect(Clod.defaultOptions.apiBase).toBe("https://api.clod.io/v1/");
    expect(Clod.defaultOptions.model).toBe("clod/deepseek-v4p1-flash");
    expect(Clod.defaultOptions.useLegacyCompletionsEndpoint).toBe(false);
  });

  test("should initialize with default apiBase and custom model", () => {
    const clod = new Clod({
      apiKey: "test-key",
      model: "clod/gemma-4-31b-it",
    });
    expect(clod.apiBase).toBe("https://api.clod.io/v1/");
    expect(clod.model).toBe("clod/gemma-4-31b-it");
  });

  test("should be recognized as supporting vision models", () => {
    expect(
      modelSupportsImages("clod", "clod/gemma-4-31b-it", undefined, undefined),
    ).toBe(true);
  });
});
