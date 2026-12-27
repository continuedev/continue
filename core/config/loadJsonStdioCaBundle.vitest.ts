import { afterEach, describe, expect, it, vi } from "vitest";

import { MCPManagerSingleton } from "../context/mcp/MCPManagerSingleton";
import { stdioServerEnv, type StdioEnvOptions } from "../context/mcp/stdioEnv";
import { testIde } from "../test/fixtures";
import { loadContinueConfigFromJson } from "./load";

/** A config.json with one local server and a global list or file of CA bundles. */
async function load(caBundlePath: string | string[]) {
  const setConnections = vi
    .spyOn(MCPManagerSingleton.getInstance(), "setConnections")
    .mockImplementation(() => {});
  const result = await loadContinueConfigFromJson(
    testIde,
    await testIde.getIdeSettings(),
    await testIde.getIdeInfo(),
    "test-id",
    {
      createLog: () => ({ logInteraction: () => {}, end: () => {} }),
    } as any,
    {
      models: [],
      requestOptions: { caBundlePath },
      experimental: {
        modelContextProtocolServers: [
          { transport: { type: "stdio", command: "server", args: [] } },
        ],
      },
    },
  );
  const server = setConnections.mock.calls
    .at(-1)![0]
    .find((s) => s.id === "continue-mcp-server-1")!;
  const notices = (result.errors ?? []).filter((e) =>
    e.message.includes("caBundlePath"),
  );
  return { server: server as StdioEnvOptions, notices };
}

const start = (server: StdioEnvOptions) =>
  stdioServerEnv(server, { commonNames: [], source: {} });

describe("a config.json local MCP server and the global caBundlePath", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is started with the first file of a list, and the person is told", async () => {
    const { server, notices } = await load(["root.pem", "issuing.pem"]);

    expect(start(server).SSL_CERT_FILE).toMatch(/root\.pem$/);
    expect(notices).toEqual([
      {
        fatal: false,
        message:
          "config.json: requestOptions.caBundlePath lists 2 files and a local MCP server takes one, so local MCP servers are given only the first, root.pem. To give them all of the certificates, put them in one PEM file and name that file in requestOptions.caBundlePath.",
      },
    ]);
  });

  it("is given a single file as before, with nothing to say", async () => {
    for (const value of ["root.pem", ["root.pem"]]) {
      const { server, notices } = await load(value);
      expect(start(server).SSL_CERT_FILE).toMatch(/root\.pem$/);
      expect(notices).toEqual([]);
    }
  });
});
