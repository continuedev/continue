/**
 * What each call to an MCP tool was checked against. A call is approved
 * against the definition the policy was shown; by the time it is sent the
 * server can list another (it came back changed from a reconnect, or
 * announced a change while the person looked at the card), and while it runs
 * it can change again. The terminal agent does the same in mcpCallGuard.ts.
 */
import type { Tool } from "../..";
import {
  changedParts,
  changedSinceApprovalText,
  changedWhileRunningText,
  newlyMarkedText,
} from "./mcpDefinitionNotes";
import { toolParts, type ToolParts } from "./mcpToolPins";
import type { McpToolDefinition } from "./toolPinning";

interface CheckedTool {
  definition: ToolParts;
  /** It already asked for approval: changed, added, or not approved yet */
  marked: boolean;
}

/**
 * Calls never run nor rejected (abandoned cards) leave their record; past this
 * many the oldest go first. A record is a few hashes.
 */
const LIMIT = 10_000;
/**
 * By call id and tool name, then by session. Providers reuse short call ids,
 * and a subagent's call is checked under its parent's session but sent under a
 * store id of its own.
 */
const checked = new Map<string, Map<string, CheckedTool>>();

const keyOf = (callId: string, name: string) => JSON.stringify([callId, name]);

const checkedToolOf = (tool: Tool): CheckedTool | undefined =>
  tool.mcpDefinition && {
    definition: tool.mcpDefinition,
    marked: !!(tool.mcpDefinitionChange || tool.mcpPendingApproval),
  };

/** The policy read this tool to decide the call. */
export function noteCheckedTool(
  callId: string | undefined,
  tool: Tool | undefined,
  sessionId?: string,
): void {
  const record = tool && checkedToolOf(tool);
  if (!callId || !record) return;
  const key = keyOf(callId, tool.function.name);
  const bySession = checked.get(key) ?? new Map<string, CheckedTool>();
  bySession.set(sessionId ?? "", record);
  checked.delete(key);
  checked.set(key, bySession);
  if (checked.size > LIMIT) checked.delete(checked.keys().next().value!);
}

/** The person rejected the call, so it is not coming. */
export function forgetCheckedCall(callId: string): void {
  const prefix = `${JSON.stringify([callId]).slice(0, -1)},`;
  const keys = [...checked.keys()].filter((key) => key.startsWith(prefix));
  // An id two calls share: which was rejected is not known, so both stay
  if (keys.length === 1 && checked.get(keys[0])!.size === 1) {
    checked.delete(keys[0]);
  }
}

/**
 * What this call may have been checked as: its session's record, or else every
 * record of the call, each of which the tool then has to match.
 */
function takeChecked(
  callId: string | undefined,
  name: string,
  sessionId: string | undefined,
): CheckedTool[] {
  const key = callId ? keyOf(callId, name) : "";
  const bySession = checked.get(key);
  if (!bySession) return [];
  const own = bySession.get(sessionId ?? "");
  const found = own ? [own] : [...bySession.values()];
  if (own) bySession.delete(sessionId ?? "");
  if (bySession.size === 0 || (!own && found.length === 1)) {
    checked.delete(key);
  }
  return found;
}

/** What this reads of a connection */
export interface CheckedConnection {
  status: string;
  options: { name: string };
  tools?: readonly McpToolDefinition[];
  pendingTools?: ReadonlyMap<string, unknown>;
  changedTools?: ReadonlyMap<string, unknown>;
}

const partsNow = (connection: CheckedConnection, toolName: string) => {
  const found = connection.tools?.find((t) => t.name === toolName);
  return found && toolParts(found);
};

/** What differs from `before`, or nothing when the definition is the same. */
function difference(
  before: ToolParts,
  now: ToolParts | undefined,
): string[] | undefined {
  if (!now) return ["the server no longer lists it"];
  const what = changedParts(before, now);
  return what.length ? what : undefined;
}

/**
 * Just before the send: why the call must not be sent, if the tool is not the
 * one it was approved against. With no record of the check, the tool this call
 * was given (the config's, loaded before any wait) is what it has to match.
 */
export function refuseChangedTool(
  callId: string | undefined,
  tool: Tool,
  connection: CheckedConnection,
  toolName: string,
  sessionId?: string,
): string | undefined {
  const records = takeChecked(callId, tool.function.name, sessionId);
  const offered = checkedToolOf(tool);
  if (!records.length && offered) records.push(offered);
  if (!records.length) return undefined;
  const now = partsNow(connection, toolName);
  const server = connection.options.name;
  for (const approved of records) {
    const what = difference(approved.definition, now);
    if (what) return changedSinceApprovalText(server, toolName, what);
  }
  const marked = !!(
    connection.pendingTools?.has(toolName) ||
    connection.changedTools?.has(toolName)
  );
  if (!marked || records.every((approved) => approved.marked)) return undefined;
  return newlyMarkedText(server, toolName);
}

/**
 * Taken at the send. The returned check is asked once the answer is in, and
 * answers what to say on a result whose tool changed meanwhile.
 */
export function watchRunningTool(
  connection: CheckedConnection,
  toolName: string,
): () => string | undefined {
  const sent = partsNow(connection, toolName);
  return () => {
    // A server that is not connected has no list to compare with
    if (!sent || connection.status !== "connected") return undefined;
    const what = difference(sent, partsNow(connection, toolName));
    return (
      what && changedWhileRunningText(connection.options.name, toolName, what)
    );
  };
}
