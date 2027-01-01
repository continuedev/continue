import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { elicitationPending } from "core/context/mcp/mcpElicitation.js";
import { enableElicitation } from "core/context/mcp/mcpElicitationClient.js";
import {
  countMcpCall,
  type McpHealthRecorder,
} from "core/context/mcp/mcpHealth.js";
import {
  SDK_NO_TIMEOUT,
  withPausableDeadline,
} from "core/context/mcp/mcpTimeouts.js";

import { logger } from "../util/logger.js";

import {
  isRequestTimeout,
  toolCallOptions,
  toolCallTimeoutError,
} from "./mcpDeadlines.js";

/** Call a tool. The limit does not run while a form of this server waits for the person. */
export function callToolPausingForForms(
  client: Client,
  server: string,
  name: string,
  args: Record<string, unknown>,
  /** The server's config, and the turn's stop: the request is cancelled */
  config: Parameters<typeof toolCallOptions>[0] & { stop?: AbortSignal },
) {
  return withPausableDeadline(
    toolCallOptions(config).timeout,
    () => elicitationPending(server) > 0,
    (signal) =>
      client.callTool({ name, arguments: args }, undefined, {
        timeout: SDK_NO_TIMEOUT,
        signal,
      }),
    config.stop,
  );
}

/**
 * The same call, counted for the server's Details: that it ran, how it ended
 * and how long it took. Never the arguments or the result
 * (core/context/mcp/mcpHealth.ts).
 */
export function callToolCounted(
  health: McpHealthRecorder,
  ...call: Parameters<typeof callToolPausingForForms>
) {
  const [, server, name, , config] = call;
  // A call the person stopped is not counted against the server
  const counted: McpHealthRecorder["call"] = (...args) => {
    if (!config.stop?.aborted) health.call(...args);
  };
  // Counted first, by the error's code; then said in words
  return countMcpCall(
    { call: counted } as McpHealthRecorder,
    () => callToolPausingForForms(...call),
    (answer) => (answer as { isError?: unknown })?.isError === true,
    Date.now,
    name,
  ).catch((error) => {
    throw isRequestTimeout(error)
      ? toolCallTimeoutError(server, name, config)
      : error;
  });
}

/** Let the client answer `elicitation/create`, and say so in the log when it cannot. */
export function enableElicitationLogged(client: Client, server: string): void {
  const elicitation = enableElicitation(client, server, undefined, (line) =>
    logger.warn(line),
  );
  if (!elicitation.enabled) {
    logger.warn(
      `Questions from ${server} are not enabled: ${elicitation.reason}`,
    );
  }
}

/** What the model reads for a call that Stop cancelled while it ran. */
export function stoppedCallError(server: string, name: string): Error {
  const error = new Error(
    `${name} was stopped by the person while it ran on the MCP server "${server}". The server was asked to cancel it, but part of it may already have happened: check what changed, and do not run it again unless they ask for it.`,
  );
  error.name = "AbortError";
  return error;
}
