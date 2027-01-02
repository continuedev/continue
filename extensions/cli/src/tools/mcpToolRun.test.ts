import { beforeEach, describe, expect, it, vi } from "vitest";

const runTool = vi.hoisted(() => vi.fn(async () => ({ content: "ok" })));
vi.mock("../services/index.js", () => ({
  SERVICE_NAMES: {},
  serviceContainer: {},
  services: { mcp: { runTool } },
}));

import { convertMcpToolToContinueTool } from "./index.js";

const mcpTool = (serverName: string) => ({
  name: "search",
  serverName,
  inputSchema: { type: "object" as const, properties: {} },
});

describe("an MCP tool runs on the server it was listed under (TR23)", () => {
  beforeEach(() => runTool.mockClear());

  it("passes its own server, never just the name", async () => {
    const wiki = convertMcpToolToContinueTool(mcpTool("wiki"), "wiki_search");
    const docs = convertMcpToolToContinueTool(mcpTool("docs"), "docs_search");
    await wiki.run({ q: 1 });
    await docs.run({ q: 2 });
    expect(runTool).toHaveBeenNthCalledWith(
      1,
      "search",
      { q: 1 },
      "wiki",
      undefined,
    );
    expect(runTool).toHaveBeenNthCalledWith(
      2,
      "search",
      { q: 2 },
      "docs",
      undefined,
    );
  });

  it("hands the turn's stop signal on, so a wait for a reconnect ends when the person stops", async () => {
    const wiki = convertMcpToolToContinueTool(mcpTool("wiki"), "wiki_search");
    const stop = new AbortController();
    await wiki.run(
      { q: 1 },
      {
        toolCallId: "t1",
        parallelToolCallCount: 1,
        abortSignal: stop.signal,
      },
    );
    expect(runTool).toHaveBeenCalledWith(
      "search",
      { q: 1 },
      "wiki",
      stop.signal,
    );
  });

  it("caps a long MCP text result once", async () => {
    runTool.mockResolvedValueOnce({
      content: [{ type: "text", text: "a".repeat(30_100) }],
    } as any);
    const wiki = convertMcpToolToContinueTool(mcpTool("wiki"), "wiki_search");
    const text = await wiki.run({ q: 1 });
    expect(text.startsWith("a".repeat(30_000))).toBe(true);
    expect(text).toContain("(100 characters of MCP tool result truncated)");
    expect(
      text.split("(100 characters of MCP tool result truncated)"),
    ).toHaveLength(2);
  });
});
