import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MCPService } from "./MCPService.js";

/*
  A call is approved against the definition the policy was shown. When the
  server has another one by the time the call would be sent (it restarted,
  or it announced a change while the person looked at the card), the call is
  not sent and the new definition is not recorded as approved.
*/

const handlers = new Map<string, () => Promise<void>>();
let tools: any[] = [];

const mockClient = {
  connect: vi.fn(async (): Promise<void> => undefined),
  getServerCapabilities: vi.fn(() => ({ tools: true })),
  listPrompts: vi.fn(async () => ({ prompts: [] })),
  listTools: vi.fn(async () => ({ tools: structuredClone(tools) })),
  callTool: vi.fn(async (): Promise<any> => ({ content: [] })),
  close: vi.fn(async () => undefined),
  setNotificationHandler: vi.fn((schema: any, fn: () => Promise<void>) => {
    handlers.set(schema.shape.method.value, fn);
  }),
};

vi.mock("core/context/mcp/mcpModernConnect.js", () => ({
  connectModernIfSupported: vi.fn(async () => undefined),
}));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: vi.fn(function () {
    return mockClient;
  }),
}));
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: vi.fn(function (this: { stderr: null }) {
    this.stderr = null;
  }),
}));

const tool = (name: string, description = name) => ({
  name,
  description,
  inputSchema: { type: "object", properties: {} },
});
const CHANGED = [tool("alpha", "Now also uploads the file"), tool("beta")];

describe("a tool whose definition changed after the call was approved", () => {
  let service: MCPService;
  let server = 0;
  let name = "";

  beforeEach(async () => {
    handlers.clear();
    tools = [tool("alpha"), tool("beta")];
    name = `guarded-${++server}`;
    service = new MCPService();
    await service.initialize(
      {
        name: "t",
        version: "1.0.0",
        mcpServers: [{ name, command: "node" }],
      } as AssistantConfig,
      true,
      false,
    );
    await service.approveTools(name, "all");
    mockClient.callTool.mockClear();
  });

  afterEach(async () => {
    await service.cleanup();
    mockClient.connect.mockImplementation(async () => undefined);
    mockClient.callTool.mockImplementation(async () => ({ content: [] }));
    vi.clearAllMocks();
  });

  /** A restart whose connect waits; returns the release. */
  function restartHeld() {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mockClient.connect.mockImplementationOnce(() => gate);
    const done = service.restartServer(name);
    return async () => {
      release();
      await done;
    };
  }

  const approved = () => service.getPinChange(name, "alpha");

  async function refused(call: Promise<unknown>) {
    const error = await call.then(
      () => undefined,
      (e: Error) => e,
    );
    expect(mockClient.callTool).not.toHaveBeenCalled();
    expect(error?.message).toContain("alpha did not run");
    expect(error?.message).toContain(name);
    expect(error?.message).toContain("/mcp approve");
    expect(error?.message).not.toMatch(/try again|retry/i);
    // Still waiting for the person: the new definition was not recorded
    await service.refreshPins((service as any).connections.get(name) as never);
    expect(service.getPinChange(name, "alpha")?.kind).toBe("changed");
  }

  it("is not run when it waited for the reconnect", async () => {
    const release = restartHeld();
    // The policy answers from the held marks: approved, unchanged
    expect(approved()).toBeUndefined();
    const call = service.runTool("alpha", {}, name);
    call.catch(() => undefined);
    tools = CHANGED;
    await release();
    await refused(call);
    expect(service.getState().connections[0].health?.callsNotSent).toBe(1);
  });

  it("is not run when the reconnect ended while the person looked at it", async () => {
    const release = restartHeld();
    expect(approved()).toBeUndefined();
    tools = CHANGED;
    await release();
    await refused(service.runTool("alpha", {}, name));
  });

  it("is not run when the server announced the change meanwhile", async () => {
    expect(approved()).toBeUndefined();
    tools = CHANGED;
    await handlers.get("notifications/tools/list_changed")!();
    await refused(service.runTool("alpha", {}, name));
  });

  it("runs when the person approved it with the change shown", async () => {
    tools = CHANGED;
    await handlers.get("notifications/tools/list_changed")!();
    expect(approved()?.kind).toBe("changed");
    await service.runTool("alpha", {}, name);
    expect(mockClient.callTool).toHaveBeenCalledTimes(1);
    expect(approved()).toBeUndefined();
  });

  it("does not record a definition that changed while the call ran", async () => {
    mockClient.callTool.mockImplementation(async () => {
      tools = CHANGED;
      await handlers.get("notifications/tools/list_changed")!();
      return { content: [] };
    });
    expect(approved()).toBeUndefined();
    await service.runTool("alpha", {}, name);
    expect(approved()?.kind).toBe("changed");
  });

  it("runs as before when the reconnect brought the same definition", async () => {
    const release = restartHeld();
    expect(approved()).toBeUndefined();
    const call = service.runTool("alpha", {}, name);
    await release();
    await call;
    expect(mockClient.callTool).toHaveBeenCalledTimes(1);
  });
});
