import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioOutputBuffer } from "core/context/mcp/stdioOutput.js";
import {
  HttpMcpServer,
  SseMcpServer,
  StdioMcpServer,
} from "node_modules/@continuedev/config-yaml/dist/schemas/mcp/index.js";

import { networkFetch } from "../util/networkFetch.js";

import { mcpServerEnvironment } from "./mcpServerEnv.js";
import { MCPConnectionInfo } from "./types.js";

export function constructSseTransport(
  serverConfig: SseMcpServer,
  apiKey: string | undefined,
): SSEClientTransport {
  // proxy, caBundlePath, useSystemCa, client certificate and verifySsl
  const fetchFn = networkFetch(serverConfig.requestOptions);

  const headers = {
    ...serverConfig.requestOptions?.headers,
    ...(apiKey && {
      Authorization: `Bearer ${apiKey}`,
    }),
  };

  return new SSEClientTransport(new URL(serverConfig.url), {
    fetch: fetchFn,
    eventSourceInit: {
      fetch: (input, init) =>
        fetchFn(
          input as RequestInfo | URL,
          {
            ...init,
            headers: {
              ...init?.headers,
              ...headers,
            },
          } as RequestInit,
        ),
    },
    requestInit: {
      headers,
    },
  });
}

export function constructHttpTransport(
  serverConfig: HttpMcpServer,
  apiKey: string | undefined,
): StreamableHTTPClientTransport {
  const headers = {
    ...serverConfig.requestOptions?.headers,
    ...(apiKey && {
      Authorization: `Bearer ${apiKey}`,
    }),
  };

  return new StreamableHTTPClientTransport(new URL(serverConfig.url), {
    fetch: networkFetch(serverConfig.requestOptions),
    requestInit: {
      headers,
    },
  });
}

export function constructStdioTransport(
  serverConfig: StdioMcpServer,
  connection: MCPConnectionInfo,
): StdioClientTransport {
  const env = mcpServerEnvironment(serverConfig);

  const transport = new StdioClientTransport({
    command: serverConfig.command,
    args: serverConfig.args || [],
    env,
    cwd: serverConfig.cwd,
    stderr: "pipe",
  });

  // What the server writes to stderr is one warning, kept to its first and
  // last few thousand characters and masked with the environment the server
  // was started with, as the extension does. A server can log for as long as
  // it runs, and can echo a credential it was given.
  const stderrStream = transport.stderr;
  if (stderrStream) {
    const output = new StdioOutputBuffer();
    let shown: string | undefined;
    stderrStream.on("data", (data: Buffer) => {
      output.append(data.toString());
      const text = output.render(env).trim();
      if (!text) return;
      // Replace the last version of it; the service empties the list at times
      const at =
        shown === undefined ? -1 : connection.warnings.lastIndexOf(shown);
      if (at >= 0) {
        connection.warnings[at] = text;
      } else {
        connection.warnings.push(text);
      }
      shown = text;
    });
  }

  return transport;
}
