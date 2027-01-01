import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MCPService } from "./MCPService.js";

/*
  Stop ends a call that is running on an MCP server: the request is cancelled
  and the result says the person stopped it. Offline: the SDK client is a fake.
*/

interface FakeClient {
  connect: ReturnType<typeof vi.fn>;
  getServerCapabilities: () => { tools: boolean };
  listTools: ReturnType<typeof vi.fn>;
  listPrompts: ReturnType<typeof vi.fn>;
  callTool: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  setNotificationHandler: ReturnType<typeof vi.fn>;
  setRequestHandler: ReturnType<typeof vi.fn>;
  registerCapabilities: ReturnType<typeof vi.fn>;
  onclose?: () => void;
}

const made = vi.hoisted(() => ({
  clients: [] as any[],
  /** Gates the next connects, in order; none: connects at once */
  gates: [] as Promise<void>[],
  tools: [] as unknown[],
}));

vi.mock("core/context/mcp/mcpModernConnect.js", () => ({
  connectModernIfSupported: vi.fn(async () => undefined),
}));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: vi.fn(function () {
    const gate = made.gates.shift();
    const client: FakeClient = {
      connect: vi.fn(() => gate ?? Promise.resolve()),
      getServerCapabilities: () => ({ tools: true }),
      listTools: vi.fn(async () => ({ tools: structuredClone(made.tools) })),
      listPrompts: vi.fn(async () => ({ prompts: [] })),
      callTool: vi.fn(async () => ({
        content: [{ type: "text", text: "result-text-91bc" }],
      })),
      close: vi.fn(async () => undefined),
      setNotificationHandler: vi.fn(),
      setRequestHandler: vi.fn(),
      registerCapabilities: vi.fn(),
    };
    made.clients.push(client);
    return client;
  }),
}));
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: vi.fn(function () {
    return { stderr: null };
  }),
}));

const TOOLS = [
  {
    name: "decompile",
    description: "Decompile a function",
    inputSchema: { type: "object", properties: { at: { type: "string" } } },
  },
  { name: "list", inputSchema: { type: "object" } },
];

const assistant = {
  name: "Test",
  version: "1.0.0",
  mcpServers: [{ name: "ghidra", command: "ghidra-mcp" }],
} as unknown as AssistantConfig;

describe("Stop during an MCP call", () => {
  let service: MCPService | undefined;

  afterEach(async () => {
    await service?.cleanup();
    service = undefined;
  });

  it("cancels the request and says the person stopped it", async () => {
    made.tools = TOOLS;
    service = new MCPService();
    await service.initialize(assistant, true, false);
    await vi.waitFor(() => expect(made.clients.length).toBe(1));
    let sent: AbortSignal | undefined;
    made.clients[0].callTool.mockImplementation(
      (
        _params: unknown,
        _schema: unknown,
        options: { signal: AbortSignal },
      ) => {
        sent = options.signal;
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            "abort",
            () => reject(options.signal.reason),
            { once: true },
          );
        });
      },
    );
    const stop = new AbortController();
    const call = service.runTool("decompile", {}, "ghidra", stop.signal);
    const outcome = call.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await vi.waitFor(() => expect(sent).toBeDefined());
    stop.abort();

    const message = await Promise.race([
      outcome,
      new Promise((r) => setTimeout(() => r("still running"), 3000)),
    ]);
    expect(message).toContain("stopped by the person");
    expect(sent?.aborted).toBe(true);
  });
});
