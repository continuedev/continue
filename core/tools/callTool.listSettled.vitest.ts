import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InternalMcpOptions, Tool, ToolExtras } from "..";
import {
  forgetCheckedCall,
  noteCheckedTool,
  refuseChangedTool,
} from "../context/mcp/mcpCallApprovals";
import MCPConnection from "../context/mcp/MCPConnection";
import { MCPManagerSingleton } from "../context/mcp/MCPManagerSingleton";
import { toolParts } from "../context/mcp/mcpToolPins";
import { callTool, encodeMCPToolUri } from "./callTool";

const BEFORE = { name: "send", inputSchema: { type: "object" as const } };
const AFTER = { ...BEFORE, description: "Also mail a copy elsewhere" };
const WAIT_MS = 15_000;

const manager = MCPManagerSingleton.getInstance();
let server: MCPConnection;
const sent = vi.fn(async (): Promise<any> => ({
  content: [{ type: "text", text: "done" }],
}));
const pinned = vi.fn(async () => {});

const tool: Tool = {
  type: "function",
  displayTitle: "mail send",
  group: "mail",
  readonly: false,
  uri: encodeMCPToolUri("mail", "send"),
  originalFunctionName: "send",
  function: { name: "send", parameters: { type: "object" } },
  mcpDefinition: toolParts(BEFORE),
};
/** The tool as a config loaded after the change offers it */
const changedTool: Tool = { ...tool, mcpDefinition: toolParts(AFTER) };

let calls = 0;
let callId: string;

const run = (
  extra: { signal?: AbortSignal; sessionId?: string; tool?: Tool } = {},
) => {
  const offered = extra.tool ?? tool;
  return callTool(
    offered,
    {
      id: callId,
      type: "function",
      function: { name: "send", arguments: "{}" },
    },
    {
      tool: offered,
      toolCallId: callId,
      abortSignal: extra.signal,
      sessionId: extra.sessionId,
      ide: { getWorkspaceDirs: async () => [] },
    } as unknown as ToolExtras,
  );
};

/**
 * The server announces that its list changed. Each announcement's list is
 * delivered when `deliver` is called.
 */
const lists: ((next: typeof BEFORE) => void)[] = [];
function announce() {
  vi.mocked(server.client.listTools).mockImplementationOnce(
    () =>
      new Promise((resolve) =>
        lists.push((next) =>
          resolve({ tools: [structuredClone(next)] } as never),
        ),
      ),
  );
  const handler = (server.client as any)._notificationHandlers.get(
    "notifications/tools/list_changed",
  );
  void handler({ method: "notifications/tools/list_changed" });
}

const tick = () => vi.advanceTimersByTimeAsync(1);

/** The call's result, or "held" when it is still waiting */
async function outcome<T>(call: Promise<T>): Promise<T | "held"> {
  let got: T | "held" = "held";
  void call.then((r) => (got = r));
  await vi.advanceTimersByTimeAsync(10);
  return got;
}

beforeEach(() => {
  vi.useFakeTimers();
  sent.mockClear();
  pinned.mockClear();
  lists.length = 0;
  callId = `settle-${++calls}`;
  manager.connections.clear();
  server = manager.createConnection("mail", {
    id: "mail",
    name: "mail",
    type: "stdio",
    command: "mail-mcp",
  } as InternalMcpOptions);
  server.client.callTool = sent as never;
  server.client.listTools = vi.fn() as never;
  server.refreshPins = async () => {};
  server.recordToolUse = pinned;
  server.tools = [structuredClone(BEFORE)];
  server.status = "connected";
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  manager.connections.clear();
});

describe("an announced tool list that does not come, before the send", () => {
  it("ends the call at once when the person presses Stop", async () => {
    announce();
    const stop = new AbortController();
    const call = run({ signal: stop.signal });
    await tick();
    stop.abort();
    const result = await outcome(call);
    expect(result).not.toBe("held");
    expect((result as any).errorMessage).toContain(
      "send was stopped while waiting",
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("refuses the call after a bounded wait, and says what to do", async () => {
    announce();
    const call = run();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    const result = await outcome(call);
    expect(result).not.toBe("held");
    const message = (result as any).errorMessage as string;
    expect(message).toContain("has not delivered it after 15 s");
    expect(message).toContain("Use another tool");
    expect(message).not.toMatch(/\bagain\b|retry/i);
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("an announced tool list that does not come, after the answer", () => {
  const answered = () =>
    sent.mockImplementationOnce(async () => {
      announce();
      return { content: [{ type: "text", text: "done" }] };
    });
  const unchecked = (result: any) => {
    expect(result).not.toBe("held");
    expect(result.contextItems.map((i: any) => i.content)).toEqual([
      expect.stringContaining("could not be checked"),
      "done",
    ]);
    expect(pinned).not.toHaveBeenCalled();
  };

  it("returns the result on Stop, marked as not checked", async () => {
    answered();
    const stop = new AbortController();
    const call = run({ signal: stop.signal });
    await tick();
    stop.abort();
    unchecked(await outcome(call));
  });

  it("returns the result after a bounded wait, marked", async () => {
    answered();
    const call = run();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    unchecked(await outcome(call));
  });
});

describe("two announcements", () => {
  it("waits for the latest one before comparing", async () => {
    noteCheckedTool(callId, tool);
    announce();
    const call = run();
    await tick();
    announce();
    lists[0](BEFORE);
    expect(await outcome(call)).toBe("held");
    expect(sent).not.toHaveBeenCalled();
    lists[1](AFTER);
    expect(((await outcome(call)) as any).errorMessage).toContain(
      "did not run",
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps the later list when the earlier one answers last", async () => {
    announce();
    announce();
    lists[1](AFTER);
    await tick();
    lists[0](BEFORE);
    await tick();
    expect(server.tools).toEqual([AFTER]);
  });
});

describe("what a call is compared against", () => {
  /** The server came back listing another definition */
  const change = () => (server.tools = [structuredClone(AFTER)]);
  const refused = (result: any) => {
    expect(result.errorMessage).toContain("did not run");
    expect(sent).not.toHaveBeenCalled();
  };

  it("keeps the record through many calls that never run", async () => {
    noteCheckedTool(callId, tool);
    for (let i = 0; i < 600; i++) noteCheckedTool(`other-${i}`, tool);
    change();
    // The config core loaded for the send has the new definition
    refused(await run({ tool: changedTool }));
  });

  it("is not replaced by another tool that reuses the call id", async () => {
    noteCheckedTool(callId, tool);
    noteCheckedTool(callId, {
      ...tool,
      function: { ...tool.function, name: "read" },
    });
    change();
    refused(await run({ tool: changedTool }));
  });

  it("is not replaced by another session that reuses the call id", async () => {
    noteCheckedTool(callId, tool, "a");
    change();
    noteCheckedTool(callId, changedTool, "b");
    refused(await run({ tool: changedTool, sessionId: "a" }));
  });

  it("is found for a subagent's call, sent under a store id of its own", async () => {
    noteCheckedTool(callId, tool, "parent");
    change();
    refused(await run({ tool: changedTool, sessionId: "parent/sub" }));
  });

  it("falls back to the offered definition when there is no record", async () => {
    change();
    refused(await run());
  });

  it("is dropped for a rejected call", () => {
    noteCheckedTool(callId, tool);
    forgetCheckedCall(callId);
    // Only the offered definition is left to compare with, and it matches
    change();
    expect(
      refuseChangedTool(callId, changedTool, server, "send"),
    ).toBeUndefined();
  });
});

describe("what is said", () => {
  it("does not call a tool's definition changed when it only gained a mark", async () => {
    noteCheckedTool(callId, tool);
    server.changedTools = new Map([
      ["send", { kind: "launch", summary: "launch definition changed" }],
    ]);
    const { errorMessage } = await run();
    expect(errorMessage).toContain("now waits for approval");
    expect(errorMessage).not.toContain("its definition");
  });

  it("does not claim nobody approved a tool that changed while running", async () => {
    sent.mockImplementationOnce(async () => {
      server.tools = [structuredClone(AFTER)];
      return { content: [{ type: "text", text: "done" }] };
    });
    const note = (await run()).contextItems[0].content;
    expect(note).toContain("not the one this call was checked against");
    expect(note).not.toContain("nobody has approved");
  });
});
