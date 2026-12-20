import { describe, expect, it } from "vitest";

import { CohereApi } from "./Cohere.js";

describe("CohereApi", () => {
  const baseConfig = {
    provider: "cohere" as const,
  };

  it("should append a trailing slash to the default apiBase", () => {
    const api = new CohereApi(baseConfig);
    expect(api.apiBase).toBe("https://api.cohere.com/v1/");
  });

  it("should append a trailing slash to a custom apiBase", () => {
    const api = new CohereApi({
      ...baseConfig,
      apiBase: "http://localhost:8080/v1",
    });
    expect(api.apiBase).toBe("http://localhost:8080/v1/");
  });
});
