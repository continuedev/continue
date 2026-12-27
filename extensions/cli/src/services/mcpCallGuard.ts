import { changedSinceApprovalText } from "core/context/mcp/mcpApprovalHold.js";
import { newlyMarkedText } from "core/context/mcp/mcpDefinitionNotes.js";
import { canonicalJson } from "core/context/mcp/toolPinning.js";

import {
  activeHold,
  offeredLists,
  recorderOf,
  type WatchedConnection,
} from "./mcpReconnectHold.js";

/*
  A call is approved against the definition the policy was shown: the held one
  while a server reconnects. By the time it is sent the server can have
  another (it came back changed, or announced a change while the person
  looked at the card). Such a call is not sent, and only a call whose
  definition stayed the same from the check to the send is recorded as
  approved.
*/

/** What was known about one tool at one moment. */
export interface ToolView {
  /** The definition offered, as canonical JSON */
  definition?: string;
  /** It asked for approval: changed, added, or not approved yet */
  marked: boolean;
  /** Read from the held lists of a server that was reconnecting */
  held: boolean;
}

export function viewTool(
  connection: WatchedConnection | undefined,
  tool: string,
): ToolView {
  const lists = connection && offeredLists(connection);
  const found = lists?.tools.find((t) => t.name === tool);
  return {
    definition: found && canonicalJson(found),
    marked: !!(lists?.pendingTools?.has(tool) || lists?.pinChanges?.has(tool)),
    held: !!(connection && activeHold(connection)),
  };
}

export class McpCallGuard {
  private readonly shown = new Map<string, ToolView>();

  private key = (server: string, tool: string) =>
    JSON.stringify([server, tool]);

  /** The policy read this tool's marks to decide a call. */
  note(
    server: string,
    tool: string,
    connection: WatchedConnection | undefined,
  ): void {
    this.shown.set(this.key(server, tool), viewTool(connection, tool));
  }

  /** What the call about to run was approved against. */
  take(
    server: string,
    tool: string,
    connection: WatchedConnection | undefined,
  ): ToolView {
    const key = this.key(server, tool);
    const view = this.shown.get(key) ?? viewTool(connection, tool);
    this.shown.delete(key);
    return view;
  }

  /**
   * Just before the send: refuses a tool that now asks for approval and did
   * not, for this definition, when the call was checked. Returns what to ask
   * after the call: whether it may be recorded as approved.
   */
  check(
    server: string,
    tool: string,
    connection: WatchedConnection,
    approved: ToolView,
  ): () => boolean {
    const sent = viewTool(connection, tool);
    const seenSo = approved.marked && approved.definition === sent.definition;
    if (sent.marked && !seenSo) {
      recorderOf(connection).callNotSent();
      throw new Error(
        approved.definition === sent.definition
          ? newlyMarkedText(server, tool)
          : changedSinceApprovalText(server, tool),
      );
    }
    return () =>
      !approved.held &&
      viewTool(connection, tool).definition === sent.definition;
  }
}
