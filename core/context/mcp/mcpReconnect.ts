/**
 * The two bounds of a server that left "connected". In a file of their own so
 * the CLI's MCP service can read them without loading MCPConnection.
 */

/**
 * How long a server that left "connected" keeps offering the tools, prompts
 * and resources it had (MCPConnection.offeredView). A reconnect inside it
 * with the same lists changes nothing the model sees: no reload, no new tool
 * list, no prompt-cache break. Past it the server's tools leave the list,
 * through the warm-cache hold (C88, toolListHold.ts), and its state shows in
 * the server list.
 */
export const MCP_RECONNECT_GRACE_MS = 30_000;

/**
 * How long a call to a server's tool waits for that server to finish
 * connecting before it is answered with the server's state.
 */
export const MCP_CALL_RECONNECT_WAIT_MS = 15_000;
/** How long a call waits for a tool list the server announced. */
export const MCP_TOOL_LIST_WAIT_MS = 15_000;
