import type { MCPServerStatus } from "../..";
import type { FromCoreProtocol, ToCoreProtocol } from "../../protocol";
import type { IMessenger } from "../../protocol/messenger";
import { MCPManagerSingleton } from "./MCPManagerSingleton";
import { mcpShownStatesForWebview } from "./mcpStatusForWebview";

/**
 * A config result about to be sent, with each server's state of now in place
 * of the one its load began with: the load awaits for a while, a state change
 * in that time is sent as `mcp/states` at once, and the older config would
 * then overwrite it in the page.
 */
export function withMcpStatesOfNow<
  T extends { config?: { mcpServerStatuses: MCPServerStatus[] } },
>(result: T): T {
  if (!result.config?.mcpServerStatuses?.length) return result;
  const now = new Map(
    mcpShownStatesForWebview(MCPManagerSingleton.getInstance()).map((s) => [
      s.id,
      s,
    ]),
  );
  return {
    ...result,
    config: {
      ...result.config,
      mcpServerStatuses: result.config.mcpServerStatuses.map((server) => ({
        ...server,
        ...now.get(server.id),
      })),
    },
  };
}

/**
 * Each MCP server's state of now, for the server list, beside the config: a
 * drop inside the grace reloads nothing, and the list still has to say it.
 * Sent on every state change (`mcp/states`) and answered when asked
 * (`mcp/getStates`), scrubbed both ways.
 */
export function serveMcpStates(
  messenger: IMessenger<ToCoreProtocol, FromCoreProtocol>,
) {
  const states = () =>
    mcpShownStatesForWebview(MCPManagerSingleton.getInstance());
  MCPManagerSingleton.getInstance().onStatesChanged = () => {
    void messenger.send("mcp/states", states());
  };
  messenger.on("mcp/getStates", async () => states());
}
