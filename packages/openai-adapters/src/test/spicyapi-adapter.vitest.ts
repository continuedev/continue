import { describe, vi } from "vitest";
import { createAdapterTests } from "./adapter-test-utils.js";

vi.mock("@continuedev/fetch", async () => {
  const actual = await vi.importActual("@continuedev/fetch");
  return {
    ...actual,
    fetchwithRequestOptions: vi.fn(),
  };
});

describe("SpicyAPI Adapter Tests", () => {
  createAdapterTests({
    providerName: "spicyapi",
    config: {
      provider: "spicyapi",
      apiKey: "sk-spicy-test",
    },
    expectedApiBase: "https://api.spicyapi.ai/v1/",
    customHeaders: {
      authorization: "Bearer sk-spicy-test",
      "content-type": "application/json",
      accept: "application/json",
    },
  });
});
