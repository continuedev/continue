import { afterEach, describe, expect, it, vi } from "vitest";

import { serviceContainer } from "../../services/ServiceContainer.js";

import { executeStreaming } from "./useChat.stream.helpers.js";

describe("a message sent when no model loaded", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is answered with the load error instead of being swallowed", async () => {
    vi.spyOn(serviceContainer, "getSync").mockReturnValue({
      state: "error",
      value: null,
      error: new Error("Failed to load config cfg.yaml: bad entry"),
    });
    const notices: string[] = [];
    await executeStreaming({
      chatHistory: [],
      model: null,
      llmApi: null,
      controller: new AbortController(),
      streamCallbacks: { onSystemMessage: (m: string) => notices.push(m) },
      currentCompactionIndex: null,
    });
    expect(notices.join("\n")).toContain("not sent");
    expect(notices.join("\n")).toContain("cfg.yaml: bad entry");
  });
});
