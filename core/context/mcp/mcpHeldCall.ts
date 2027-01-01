import { canonicalJson } from "./toolPinning";

/**
 * A call approved while its server was reconnecting was approved against the
 * definition held from before the drop (MCPConnection.offeredView). The
 * server that comes back may list another definition under the same name, and
 * running that one, then pinning it as approved, would mean the person never
 * sees that it changed.
 */

/** What this reads of a connection */
export interface HeldConnection {
  options: { name: string };
  tools?: readonly { name: string }[];
  pendingTools?: ReadonlyMap<string, unknown>;
  changedTools?: ReadonlyMap<string, { kind: string }>;
  offeredView?: () =>
    | {
        status: { tools: readonly { name: string }[] };
        pendingTools: ReadonlyMap<string, unknown>;
        changedTools: ReadonlyMap<string, { kind: string }>;
      }
    | undefined;
}

export interface OfferedMarks {
  mcpPendingApproval?: unknown;
  mcpDefinitionChange?: unknown;
}

const definition = (
  tools: readonly { name: string }[] | undefined,
  name: string,
) => canonicalJson(tools?.find((t) => t.name === name) ?? null);

/**
 * Taken before the call waits for the server. The returned check is asked once
 * the server is back, and answers why the call must not be sent, if it must
 * not: the tool waits for approval, or its pin is flagged, in a way the marks
 * the call was approved under did not show.
 */
export function holdToolMarks(
  connection: HeldConnection,
  toolName: string,
  offered: OfferedMarks | undefined,
): () => string | undefined {
  const view = connection.offeredView?.();
  const held = view && {
    definition: definition(view.status.tools, toolName),
    pending: view.pendingTools.has(toolName),
    changed: view.changedTools.has(toolName),
  };
  return () => {
    const pending = !!connection.pendingTools?.has(toolName);
    const changed = !!connection.changedTools?.has(toolName);
    if (!pending && !changed) return undefined;
    const moved =
      held && held.definition !== definition(connection.tools, toolName);
    const unseen =
      (pending && !(held ? held.pending : offered?.mcpPendingApproval)) ||
      (changed && !(held ? held.changed : offered?.mcpDefinitionChange));
    if (!moved && !unseen) return undefined;
    const server = connection.options.name;
    return [
      `${toolName} did not run: the tool changed while the MCP server "${server}" reconnected, so the approval this call had does not cover it. Nothing was sent to the server.`,
      `The next request lists the tool for approval. Use another tool for now, or tell the person to review ${toolName} under "${server}" in the MCP servers list.`,
    ].join("\n");
  };
}

/** The definition a call is sent under, to see that it is still the one there. */
export function toolDefinitionNow(
  connection: HeldConnection,
  toolName: string,
): () => boolean {
  const sent = definition(connection.tools, toolName);
  return () => definition(connection.tools, toolName) === sent;
}
