import { describe, expect, it, vi } from "vitest";

import SpicyAPI from "./SpicyAPI.js";

describe("SpicyAPI model discovery", () => {
  it("keeps full chat IDs from a mixed catalog in provider order", async () => {
    const llm = new SpicyAPI({ model: "AUTODETECT", apiKey: "test-key" });
    const request = vi.spyOn(llm, "fetch").mockResolvedValue(
      Response.json({
        data: [
          { id: "openai/gpt-5.4/chat" },
          { id: "example/image/generate" },
          { id: "deepseek/v4.1-flash/chat" },
          { id: "example/chat/video" },
        ],
      }),
    );

    await expect(llm.listModels()).resolves.toEqual([
      "openai/gpt-5.4/chat",
      "deepseek/v4.1-flash/chat",
    ]);
    expect(request).toHaveBeenCalledWith(
      new URL("https://api.spicyapi.ai/v1/models"),
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
      }),
    );
  });

  it("does not offer a media model when no chat models are available", async () => {
    const llm = new SpicyAPI({ model: "AUTODETECT", apiKey: "test-key" });
    vi.spyOn(llm, "fetch").mockResolvedValue(
      Response.json({ data: [{ id: "example/audio/speech" }] }),
    );

    await expect(llm.listModels()).resolves.toEqual([]);
  });
});
