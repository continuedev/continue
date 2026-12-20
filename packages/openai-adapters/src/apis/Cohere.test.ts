import { afterEach, describe, expect, it, vi } from "vitest";

import * as util from "../util.js";
import { CohereApi } from "./Cohere.js";

describe("CohereApi", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [undefined, "https://api.cohere.com/v1"],
    ["https://example.com/proxy/v1", "https://example.com/proxy/v1"],
    ["https://example.com/proxy/v1/", "https://example.com/proxy/v1"],
  ])("preserves the base path for apiBase %s", async (apiBase, base) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ meta: { tokens: {} } }))
      .mockResolvedValueOnce(new Response(""))
      .mockResolvedValueOnce(Response.json({ results: [] }))
      .mockResolvedValueOnce(Response.json({ embeddings: [] }));
    vi.spyOn(util, "customFetch").mockReturnValue(request);

    const api = new CohereApi({ provider: "cohere", apiBase });
    const signal = new AbortController().signal;
    const chat = { model: "command", messages: [] };

    await api.chatCompletionNonStream(chat, signal);
    await api.chatCompletionStream({ ...chat, stream: true }, signal).next();
    await api.rerank({ model: "rerank", query: "q", documents: ["doc"] });
    await api.embed({ model: "embed", input: "doc" });

    expect(request.mock.calls.map(([url]) => url.href)).toEqual([
      `${base}/chat`,
      `${base}/chat`,
      `${base}/rerank`,
      `${base}/embed`,
    ]);
  });
});
