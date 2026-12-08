import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  InternalSseMcpOptions,
  InternalStdioMcpOptions,
  InternalWebsocketMcpOptions,
} from "../..";
import * as ideUtils from "../../util/ideUtils";
import MCPConnection from "./MCPConnection";

// Mock the shell path utility
vi.mock("../../util/shellPath", () => ({
  getEnvPathFromUserShell: vi
    .fn()
    .mockResolvedValue("/usr/local/bin:/usr/bin:/bin"),
}));

describe("MCPConnection", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("constructor", () => {
    it("should create instance with stdio transport", () => {
      const options: InternalStdioMcpOptions = {
        name: "test-mcp",
        id: "test-id",
        type: "stdio",
        command: "test-cmd",
        args: ["--test"],
        env: { TEST: "true" },
      };

      const conn = new MCPConnection(options);
      expect(conn).toBeInstanceOf(MCPConnection);
      expect(conn.status).toBe("not-connected");
    });

    it("should create instance with stdio transport including cwd", () => {
      const options: InternalStdioMcpOptions = {
        name: "test-mcp",
        id: "test-id",
        type: "stdio",
        command: "test-cmd",
        args: ["--test"],
        env: { TEST: "true" },
        cwd: "/path/to/working/directory",
      };

      const conn = new MCPConnection(options);
      expect(conn).toBeInstanceOf(MCPConnection);
      expect(conn.status).toBe("not-connected");
      if (conn.options.type === "stdio") {
        expect(conn.options.cwd).toBe("/path/to/working/directory");
      }
    });

    it("should create instance with websocket transport", () => {
      const options: InternalWebsocketMcpOptions = {
        name: "test-mcp",
        id: "test-id",
        type: "websocket",
        url: "ws://test.com",
      };

      const conn = new MCPConnection(options);
      expect(conn).toBeInstanceOf(MCPConnection);
      expect(conn.status).toBe("not-connected");
    });

    it("should create instance with SSE transport", () => {
      const options: InternalSseMcpOptions = {
        name: "test-mcp",
        id: "test-id",
        type: "sse",
        url: "http://test.com/events",
      };

      const conn = new MCPConnection(options);
      expect(conn).toBeInstanceOf(MCPConnection);
      expect(conn.status).toBe("not-connected");
    });

    it("should create instance with SSE transport and custom headers", () => {
      const options: InternalSseMcpOptions = {
        name: "test-mcp",
        id: "test-id",
        type: "sse",
        url: "http://test.com/events",
        requestOptions: {
          headers: {
            Authorization: "Bearer token123",
            "X-Custom-Header": "custom-value",
          },
        },
      };

      const conn = new MCPConnection(options);
      expect(conn).toBeInstanceOf(MCPConnection);
      expect(conn.status).toBe("not-connected");
    });

    it("should throw on invalid transport type", async () => {
      const options = {
        name: "test-mcp",
        id: "test-id",
        type: "invalid" as any,
        url: "",
      };

      const conn = new MCPConnection(options);
      const abortController = new AbortController();

      // The validation now happens during connectClient, not constructor
      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("error");
      expect(conn.errors[0]).toContain("Unsupported transport type: invalid");
    });
  });

  describe("getStatus", () => {
    it("should return current status", () => {
      const options: InternalStdioMcpOptions = {
        name: "test-mcp",
        id: "test-id",
        type: "stdio",
        command: "test",
        args: [],
      };

      const conn = new MCPConnection(options);
      const status = conn.getStatus();

      expect(status).toEqual({
        ...options,
        errors: [],
        infos: [],
        isProtectedResource: false,
        prompts: [],
        resources: [],
        resourceTemplates: [],
        tools: [],
        status: "not-connected",
      });
    });
  });

  describe("resolveCwd", () => {
    const baseOptions = {
      name: "test-mcp",
      id: "test-id",
      type: "stdio" as const,
      command: "test-cmd",
      args: [],
    };

    it("should return absolute cwd unchanged", async () => {
      const conn = new MCPConnection(baseOptions);

      await expect((conn as any).resolveCwd("/tmp/project")).resolves.toBe(
        "/tmp/project",
      );
    });

    it("should resolve relative cwd using IDE workspace", async () => {
      const ide = {} as any;
      const mockResolve = vi
        .spyOn(ideUtils, "resolveRelativePathInDir")
        .mockResolvedValue("file:///workspace/src");
      const conn = new MCPConnection(baseOptions, { ide });

      await expect((conn as any).resolveCwd("src")).resolves.toBe(
        "/workspace/src",
      );
      expect(mockResolve).toHaveBeenCalledWith("src", ide);
    });

    it("should fall back to homedir for remote URIs that cannot be used as local cwd", async () => {
      const ide = {} as any;
      vi.spyOn(ideUtils, "resolveRelativePathInDir").mockResolvedValue(
        "vscode-remote://ssh-remote+192.168.137.2/home/user/project",
      );
      const conn = new MCPConnection(baseOptions, { ide });

      const { homedir } = require("os");
      await expect((conn as any).resolveCwd("src")).resolves.toBe(homedir());
    });
  });

  describe("connectClient", () => {
    const options: InternalStdioMcpOptions = {
      name: "test-mcp",
      id: "test-id",
      type: "stdio",
      command: "test-cmd",
      args: [],
    };

    it("should connect successfully", async () => {
      const conn = new MCPConnection(options);
      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockResolvedValue(undefined);
      const mockGetServerCapabilities = vi
        .spyOn(Client.prototype, "getServerCapabilities")
        .mockReturnValue({
          resources: {},
          tools: {},
          prompts: {},
        });

      const mockListResources = vi
        .spyOn(Client.prototype, "listResources")
        .mockResolvedValue({
          resources: [{ name: "test-resource", uri: "test-uri" }],
        });
      const mockListTools = vi
        .spyOn(Client.prototype, "listTools")
        .mockResolvedValue({
          tools: [
            {
              name: "test-tool",
              inputSchema: {
                type: "object",
              },
            },
          ],
        });
      const mockListPrompts = vi
        .spyOn(Client.prototype, "listPrompts")
        .mockResolvedValue({ prompts: [{ name: "test-prompt" }] });

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("connected");
      expect(conn.resources).toHaveLength(1);
      expect(conn.tools).toHaveLength(1);
      expect(conn.prompts).toHaveLength(1);
      expect(mockConnect).toHaveBeenCalled();
    });

    it("should handle custom connection timeout", async () => {
      const conn = new MCPConnection({ ...options, timeout: 1500 });
      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation(
          () => new Promise((resolve) => setTimeout(resolve, 1000)),
        );

      // Mock the required methods for successful connection
      const mockGetServerCapabilities = vi
        .spyOn(Client.prototype, "getServerCapabilities")
        .mockReturnValue({
          resources: {},
          tools: {},
          prompts: {},
        });

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("connected");
      expect(mockConnect).toHaveBeenCalled();
    });

    it("should handle connection timeout", async () => {
      const conn = new MCPConnection({ ...options, timeout: 50 });
      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation(
          () => new Promise((resolve) => setTimeout(resolve, 100)),
        );

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("error");
      expect(conn.errors[0]).toContain("Failed to connect");
      // The connection should timeout before connect is called due to transport construction
      // Since transport construction happens first, and we're not mocking that,
      // the timeout will happen during transport construction or connect attempt
    });

    it("should handle already connected state", async () => {
      const conn = new MCPConnection(options);
      conn.status = "connected";

      const mockConnect = vi.spyOn(Client.prototype, "connect");
      const abortController = new AbortController();

      await conn.connectClient(false, abortController.signal);

      expect(mockConnect).not.toHaveBeenCalled();
      expect(conn.status).toBe("connected");
    });

    it("should handle transport errors", async () => {
      const conn = new MCPConnection(options);
      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockRejectedValue(new Error("spawn test-cmd ENOENT"));

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("error");
      expect(conn.errors[0]).toContain('command "test-cmd" not found');
      expect(mockConnect).toHaveBeenCalled();
    });

    it("should close pending transport when aborted externally during connect", async () => {
      const conn = new MCPConnection(options);
      let closeSpy: ReturnType<typeof vi.spyOn> | undefined;
      let resolveConnect: (() => void) | undefined;

      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation((transport) => {
          closeSpy = vi.spyOn(transport, "close").mockResolvedValue(undefined);
          return new Promise<void>((resolve) => {
            resolveConnect = resolve;
          });
        });
      const mockGetServerCapabilities = vi
        .spyOn(Client.prototype, "getServerCapabilities")
        .mockReturnValue({ tools: {} });

      const abortController = new AbortController();
      const connectPromise = conn.connectClient(false, abortController.signal);

      await vi.waitFor(() => {
        expect(mockConnect).toHaveBeenCalledTimes(1);
      });

      abortController.abort();
      await connectPromise;

      await vi.waitFor(() => {
        expect(closeSpy).toHaveBeenCalledTimes(1);
      });

      // Late resolution after abort must not flip status or query capabilities
      resolveConnect?.();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(conn.status).not.toBe("connected");
      expect(mockGetServerCapabilities).not.toHaveBeenCalled();
    });

    it("should close pending transport on connection timeout", async () => {
      const conn = new MCPConnection({ ...options, timeout: 50 });
      let closeSpy: ReturnType<typeof vi.spyOn> | undefined;
      let resolveConnect: (() => void) | undefined;

      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation((transport) => {
          closeSpy = vi.spyOn(transport, "close").mockResolvedValue(undefined);
          return new Promise<void>((resolve) => {
            resolveConnect = resolve;
          });
        });

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(mockConnect).toHaveBeenCalledTimes(1);
      expect(conn.status).toBe("error");
      expect(conn.errors[0]).toContain("Connection timed out");
      await vi.waitFor(() => {
        expect(closeSpy).toHaveBeenCalledTimes(1);
      });

      // Late resolution after timeout must not flip status back to connected
      resolveConnect?.();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(conn.status).toBe("error");
    });

    it("should not connect if aborted while constructStdioTransport is awaited", async () => {
      const conn = new MCPConnection(options);
      const mockTransport = {
        start: vi.fn().mockResolvedValue(undefined),
        send: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
      };
      let resolveTransport: ((t: typeof mockTransport) => void) | undefined;

      vi.spyOn(conn as any, "constructStdioTransport").mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveTransport = resolve;
          }),
      );
      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockResolvedValue(undefined);

      const abortController = new AbortController();
      const connectPromise = conn.connectClient(false, abortController.signal);

      await vi.waitFor(() => {
        expect(resolveTransport).toBeDefined();
      });

      abortController.abort();
      await connectPromise;

      resolveTransport?.(mockTransport);
      await vi.waitFor(() => {
        expect(mockTransport.close).toHaveBeenCalledTimes(1);
      });
      expect(mockConnect).not.toHaveBeenCalled();
      expect(conn.status).not.toBe("connected");
    });

    it("should close failed HTTP transport and track SSE transport on no-type fallback", async () => {
      const conn = new MCPConnection({
        name: "test-fallback",
        id: "fallback-id",
        url: "http://test.com/mcp",
      } as any);

      let httpCloseSpy: ReturnType<typeof vi.spyOn> | undefined;
      let sseCloseSpy: ReturnType<typeof vi.spyOn> | undefined;
      let connectCalls = 0;

      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation((transport) => {
          connectCalls += 1;
          if (connectCalls === 1) {
            httpCloseSpy = vi
              .spyOn(transport, "close")
              .mockResolvedValue(undefined);
            return Promise.reject(new Error("HTTP connect failed"));
          }
          sseCloseSpy = vi
            .spyOn(transport, "close")
            .mockResolvedValue(undefined);
          return new Promise(() => {});
        });

      const abortController = new AbortController();
      const connectPromise = conn.connectClient(false, abortController.signal);

      await vi.waitFor(() => {
        expect(mockConnect).toHaveBeenCalledTimes(2);
      });
      expect(httpCloseSpy).toHaveBeenCalledTimes(1);

      abortController.abort();
      await connectPromise;

      await vi.waitFor(() => {
        expect(sseCloseSpy).toHaveBeenCalledTimes(1);
      });
    });

    it("should preserve stdio already started retry path", async () => {
      const conn = new MCPConnection(options);
      let closeSpy: ReturnType<typeof vi.spyOn> | undefined;
      let connectCalls = 0;

      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation((transport) => {
          connectCalls += 1;
          if (connectCalls === 1) {
            closeSpy = vi
              .spyOn(transport, "close")
              .mockResolvedValue(undefined);
            return Promise.reject(
              new Error("StdioClientTransport already started!"),
            );
          }
          return Promise.resolve(undefined);
        });
      const mockClientClose = vi
        .spyOn(Client.prototype, "close")
        .mockResolvedValue(undefined);
      vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(mockConnect).toHaveBeenCalledTimes(2);
      expect(mockClientClose).toHaveBeenCalledTimes(1);
      expect(conn.status).toBe("connected");
      expect(closeSpy).not.toHaveBeenCalled();
    });

    it("should not close transport on successful connect", async () => {
      const conn = new MCPConnection(options);
      let closeSpy: ReturnType<typeof vi.spyOn> | undefined;

      vi.spyOn(Client.prototype, "connect").mockImplementation((transport) => {
        closeSpy = vi.spyOn(transport, "close").mockResolvedValue(undefined);
        return Promise.resolve(undefined);
      });
      vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("connected");
      expect(closeSpy).not.toHaveBeenCalled();
    });

    it("should remove external abort listener when connectClient settles", async () => {
      const conn = new MCPConnection(options);
      vi.spyOn(Client.prototype, "connect").mockResolvedValue(undefined);
      vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});

      const abortController = new AbortController();
      const addSpy = vi.spyOn(abortController.signal, "addEventListener");
      const removeSpy = vi.spyOn(abortController.signal, "removeEventListener");

      await conn.connectClient(false, abortController.signal);

      expect(addSpy).toHaveBeenCalledWith("abort", expect.any(Function), {
        once: true,
      });
      const addedHandler = addSpy.mock.calls[0][1];
      expect(removeSpy).toHaveBeenCalledWith("abort", addedHandler);
    });

    it.skip("should include stderr output in error message when stdio command fails", async () => {
      // Clear any existing mocks to ensure we get real behavior
      vi.restoreAllMocks();

      // Use a command that will definitely fail and produce stderr output
      const failingOptions: InternalStdioMcpOptions = {
        name: "failing-mcp",
        id: "failing-id",
        type: "stdio",
        command: "node",
        args: [
          "-e",
          "console.error('Custom error message from stderr'); process.exit(1);",
        ],
        timeout: 5000, // Give enough time for the command to run and fail
      };

      const conn = new MCPConnection(failingOptions);
      const abortController = new AbortController();

      await conn.connectClient(false, abortController.signal);

      expect(conn.status).toBe("error");
      expect(conn.errors).toHaveLength(1);
      expect(conn.errors[0]).toContain("Failed to connect");
      expect(conn.errors[0]).toContain("Process output:");
      expect(conn.errors[0]).toContain("STDERR:");
      expect(conn.errors[0]).toContain("Custom error message from stderr");
    });
  });

  describe("disconnect", () => {
    const options: InternalStdioMcpOptions = {
      name: "test-mcp",
      id: "test-id",
      type: "stdio",
      command: "test-cmd",
      args: [],
    };

    it("should resolve and set status to not-connected on a never-connected instance", async () => {
      const conn = new MCPConnection(options);

      await expect(conn.disconnect()).resolves.toBeUndefined();
      expect(conn.status).toBe("not-connected");

      await expect(conn.disconnect(true)).resolves.toBeUndefined();
      expect(conn.status).toBe("disabled");
    });

    it("should resolve and set status to not-connected after an aborted connect", async () => {
      const conn = new MCPConnection(options);
      const mockConnect = vi
        .spyOn(Client.prototype, "connect")
        .mockImplementation((transport) => {
          vi.spyOn(transport, "close").mockResolvedValue(undefined);
          return new Promise(() => {});
        });

      const abortController = new AbortController();
      const connectPromise = conn.connectClient(false, abortController.signal);

      await vi.waitFor(() => {
        expect(mockConnect).toHaveBeenCalledTimes(1);
      });

      abortController.abort();
      await connectPromise;

      await expect(conn.disconnect()).resolves.toBeUndefined();
      expect(conn.status).toBe("not-connected");
    });

    it("should reset status even if closing transport throws", async () => {
      const conn = new MCPConnection(options);
      vi.spyOn(Client.prototype, "connect").mockImplementation((transport) => {
        vi.spyOn(transport, "close").mockRejectedValue(
          new Error("transport close failed"),
        );
        return Promise.resolve(undefined);
      });
      vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});

      const abortController = new AbortController();
      await conn.connectClient(false, abortController.signal);
      expect(conn.status).toBe("connected");

      await expect(conn.disconnect()).rejects.toThrow("transport close failed");
      expect(conn.status).toBe("not-connected");
    });
  });

  describe.skip("actually connect to Filesystem MCP", () => {
    it("should connect and include correct tools", async () => {
      const conn = new MCPConnection({
        id: "filesystem",
        name: "Filesystem",
        type: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
      });

      try {
        const abortController = new AbortController();
        await conn.connectClient(false, abortController.signal);
        expect(conn.status).toBe("connected");
      } finally {
        await conn.disconnect();
      }
    });
  });

  describe("resolveCommandForPlatform", () => {
    const baseOptions: InternalStdioMcpOptions = {
      name: "test-mcp",
      id: "test-id",
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    };

    it("should NOT wrap with cmd.exe when Windows host connects to WSL remote", async () => {
      const mockIde = {
        getIdeInfo: vi.fn().mockResolvedValue({ remoteName: "wsl" }),
      } as any;

      const conn = new MCPConnection(baseOptions, { ide: mockIde });

      // Mock process.platform to be win32
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "win32" });

      try {
        const result = await (conn as any).resolveCommandForPlatform("npx", [
          "-y",
          "test",
        ]);
        // Should NOT wrap with cmd.exe when in WSL
        expect(result.command).toBe("npx");
        expect(result.args).toEqual(["-y", "test"]);
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    });

    it("should wrap with cmd.exe when Windows host is local (not WSL)", async () => {
      const mockIde = {
        getIdeInfo: vi.fn().mockResolvedValue({ remoteName: "" }),
      } as any;

      const conn = new MCPConnection(baseOptions, { ide: mockIde });

      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "win32" });

      try {
        const result = await (conn as any).resolveCommandForPlatform("npx", [
          "-y",
          "test",
        ]);
        // Should wrap with cmd.exe for local Windows
        expect(result.command).toBe("cmd.exe");
        expect(result.args).toEqual(["/c", "npx", "-y", "test"]);
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    });

    it("should NOT wrap with cmd.exe on Linux regardless of batch command", async () => {
      const conn = new MCPConnection(baseOptions);

      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      try {
        const result = await (conn as any).resolveCommandForPlatform("npx", [
          "-y",
          "test",
        ]);
        expect(result.command).toBe("npx");
        expect(result.args).toEqual(["-y", "test"]);
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    });

    it("should NOT wrap non-batch commands even on Windows", async () => {
      const mockIde = {
        getIdeInfo: vi.fn().mockResolvedValue({ remoteName: "" }),
      } as any;

      const conn = new MCPConnection(baseOptions, { ide: mockIde });

      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "win32" });

      try {
        const result = await (conn as any).resolveCommandForPlatform("python", [
          "script.py",
        ]);
        // python is not in WINDOWS_BATCH_COMMANDS, so no wrapping
        expect(result.command).toBe("python");
        expect(result.args).toEqual(["script.py"]);
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    });
  });
});
