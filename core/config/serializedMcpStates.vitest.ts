import { afterEach, describe, expect, it } from "vitest";

import type { InternalMcpOptions } from "..";
import { MCPManagerSingleton } from "../context/mcp/MCPManagerSingleton";
import { ConfigHandler } from "./ConfigHandler";

afterEach(() => {
  MCPManagerSingleton.getInstance().connections.clear();
});

describe("a config result on its way to the page", () => {
  it("has each MCP server's state of now, not the one the load began with", async () => {
    const connection = MCPManagerSingleton.getInstance().createConnection(
      "db",
      {
        id: "db",
        name: "db",
        type: "stdio",
        command: "db-mcp",
      } as InternalMcpOptions,
    );
    connection.status = "connected";

    // Loaded while the server was still starting again
    const loaded = {
      config: {
        mcpServerStatuses: [
          {
            id: "db",
            status: "reconnecting",
            errors: ["old stop message"],
            infos: [],
            tools: [{ name: "query" }],
          },
        ],
      },
      errors: [],
      configLoadInterrupted: false,
    };
    const handler = {
      isInitialized: Promise.resolve(),
      additionalContextProviders: [],
      currentProfile: { getSerializedConfig: async () => loaded },
    };

    const result = await ConfigHandler.prototype.getSerializedConfig.call(
      handler as any,
    );

    expect(result.config?.mcpServerStatuses[0]).toMatchObject({
      status: "connected",
      errors: [],
      tools: [{ name: "query" }],
    });
  });
});
