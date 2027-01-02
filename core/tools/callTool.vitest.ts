import { describe, expect, test, vi } from "vitest";

import type { Tool, ToolCall, ToolExtras } from "..";
import type { McpHealthRecorder } from "../context/mcp/mcpHealth";
import { validateMultiEdit } from "../edit/searchAndReplace/multiEditValidation";
import { callTool, encodeMCPToolUri } from "./callTool";
import { multiEditTool } from "./definitions/multiEdit";

const mcpCalls = vi.hoisted(() => [] as unknown[]);
const mcpServer = vi.hoisted(() => ({
  health: undefined as unknown as McpHealthRecorder,
  answer: undefined as (() => unknown) | undefined,
}));
vi.mock("../context/mcp/MCPManagerSingleton", async () => {
  const { McpHealthRecorder } = await import("../context/mcp/mcpHealth");
  mcpServer.health = new McpHealthRecorder();
  return {
    MCPManagerSingleton: {
      getInstance: () => ({
        getConnection: () => ({
          options: {},
          status: "connected",
          health: mcpServer.health,
          recordToolUse: async () => {},
          client: {
            callTool: async (request: unknown) => {
              mcpCalls.push(request);
              return mcpServer.answer
                ? mcpServer.answer()
                : { content: [{ type: "text", text: "done" }] };
            },
          },
        }),
      }),
    },
  };
});

const multiEditArgs = vi.hoisted(() => [] as unknown[]);
vi.mock("./implementations/exactEdits", () => ({
  singleFindAndReplaceImpl: async () => [],
  multiEditImpl: async (args: unknown) => {
    multiEditArgs.push(args);
    return [];
  },
}));

function toolCall(name: string, args: Record<string, unknown>): ToolCall {
  return {
    id: "call_1",
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

const extras = (tool: Tool) =>
  ({
    tool,
    ide: { getWorkspaceDirs: async () => [] },
  }) as unknown as ToolExtras;

// Some models send an array, boolean or number as a JSON string (upstream 13350)
describe("callTool reads strings as the schema's type", () => {
  const mcpTool: Tool = {
    type: "function",
    displayTitle: "Toggle",
    group: "srv",
    readonly: false,
    uri: encodeMCPToolUri("srv", "toggle"),
    function: {
      name: "toggle",
      parameters: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          count: { type: "integer" },
          label: { type: "string" },
        },
      },
    },
  };

  test('an MCP tool gets a boolean for "true", and its strings as sent', async () => {
    const result = await callTool(
      mcpTool,
      toolCall("toggle", { enabled: "true", count: "3", label: "true" }),
      extras(mcpTool),
    );

    expect(result.errorMessage).toBeUndefined();
    expect(mcpCalls.at(-1)).toEqual({
      name: "toggle",
      arguments: { enabled: true, count: 3, label: "true" },
    });
    expect(result.argRepairs).toEqual([
      {
        kind: "string-to-literal",
        argument: "enabled",
        from: "true",
        to: true,
      },
      { kind: "string-to-literal", argument: "count", from: "3", to: 3 },
    ]);
  });

  test("an MCP call is counted by how it ended, and the counts hold neither its arguments nor its result", async () => {
    const before = mcpServer.health.snapshot();
    try {
      mcpServer.answer = () => ({
        content: [{ type: "text", text: "result-text-91bc" }],
      });
      await callTool(
        mcpTool,
        toolCall("toggle", { label: "argument-value-7f3a" }),
        extras(mcpTool),
      );
      mcpServer.answer = () => ({
        isError: true,
        content: [{ type: "text", text: "no such label argument-value-7f3a" }],
      });
      const failed = await callTool(
        mcpTool,
        toolCall("toggle", { label: "argument-value-7f3a" }),
        extras(mcpTool),
      );
      expect(failed.errorMessage).toContain("argument-value-7f3a");
    } finally {
      mcpServer.answer = undefined;
    }

    const after = mcpServer.health.snapshot();
    expect(after.calls - before.calls).toBe(2);
    expect(after.callsFailed - before.callsFailed).toBe(1);
    expect(after.callsTimedOut - before.callsTimedOut).toBe(0);
    expect(after.lastCallMs).toBeTypeOf("number");
    expect(JSON.stringify(after)).not.toContain("argument-value-7f3a");
    expect(JSON.stringify(after)).not.toContain("result-text-91bc");
    expect(after.lastError).toBeUndefined();
  });

  test("a call whose arguments already fit records no repair", async () => {
    const result = await callTool(
      mcpTool,
      toolCall("toggle", { enabled: false, label: "10" }),
      extras(mcpTool),
    );

    expect(mcpCalls.at(-1)).toEqual({
      name: "toggle",
      arguments: { enabled: false, label: "10" },
    });
    expect(result.argRepairs).toBeUndefined();
  });

  test("multi_edit runs with edits sent as a JSON string", async () => {
    const edits = [{ old_string: "one", new_string: "two" }];
    const result = await callTool(
      multiEditTool,
      toolCall(multiEditTool.function.name, {
        filepath: "a.txt",
        edits: JSON.stringify(edits),
      }),
      extras(multiEditTool),
    );

    expect(result.errorMessage).toBeUndefined();
    expect(multiEditArgs.at(-1)).toEqual({ filepath: "a.txt", edits });
    expect(validateMultiEdit(multiEditArgs.at(-1)).edits).toEqual(edits);
    expect(result.argRepairs?.map((r) => r.argument)).toEqual(["edits"]);
  });
});

describe("callTool keeps MCP images, blobs and structured results", () => {
  const mcpTool: Tool = {
    type: "function",
    displayTitle: "Snap",
    group: "srv",
    readonly: true,
    uri: encodeMCPToolUri("srv", "snap"),
    function: { name: "snap", parameters: { type: "object", properties: {} } },
  };

  test("an image result is a type-and-size placeholder, not base64", async () => {
    mcpServer.answer = () => ({
      content: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
    });
    try {
      const result = await callTool(
        mcpTool,
        toolCall("snap", {}),
        extras(mcpTool),
      );
      expect(result.errorMessage).toBeUndefined();
      expect(result.contextItems[0].content).toBe("[image image/png, 3 bytes]");
      expect(result.contextItems[0].content).not.toContain("AAAA");
    } finally {
      mcpServer.answer = undefined;
    }
  });

  test("a blob resource is described instead of dropped", async () => {
    mcpServer.answer = () => ({
      content: [
        {
          type: "resource",
          resource: {
            uri: "file:///tmp/a.bin",
            blob: "AAAA",
            mimeType: "application/octet-stream",
          },
        },
      ],
    });
    try {
      const result = await callTool(
        mcpTool,
        toolCall("snap", {}),
        extras(mcpTool),
      );
      expect(result.contextItems[0].content).toContain("file:///tmp/a.bin");
      expect(result.contextItems[0].content).toContain(
        "application/octet-stream",
      );
    } finally {
      mcpServer.answer = undefined;
    }
  });

  test("a long text result is capped with one truncation note", async () => {
    mcpServer.answer = () => ({
      content: [{ type: "text", text: "a".repeat(30_100) }],
    });
    try {
      const result = await callTool(
        mcpTool,
        toolCall("snap", {}),
        extras(mcpTool),
      );
      expect(
        result.contextItems[0].content.startsWith("a".repeat(30_000)),
      ).toBe(true);
      expect(result.contextItems[0].content).toContain(
        "(100 characters of MCP tool result truncated)",
      );
    } finally {
      mcpServer.answer = undefined;
    }
  });

  test("structured content is used when the content list is empty", async () => {
    mcpServer.answer = () => ({
      content: [],
      structuredContent: { ok: true },
    });
    try {
      const result = await callTool(
        mcpTool,
        toolCall("snap", {}),
        extras(mcpTool),
      );
      expect(result.contextItems[0].content).toContain('"ok": true');
    } finally {
      mcpServer.answer = undefined;
    }
  });
});
