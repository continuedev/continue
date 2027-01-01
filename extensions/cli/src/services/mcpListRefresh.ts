import {
  PromptListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  listPromptsPaged,
  listToolsPaged,
  type ListingClient,
} from "core/context/mcp/mcpClientLists.js";
import {
  listChangeNotice,
  suspiciousPromptNotice,
} from "core/context/mcp/mcpListNotices.js";

import { getErrorString } from "../util/error.js";
import { logger } from "../util/logger.js";

import {
  isRequestTimeout,
  McpConnectTimeoutError,
  withTimeout,
} from "./mcpDeadlines.js";
import {
  countToolListChange,
  type HoldableConnection,
} from "./mcpReconnectHold.js";

/**
 * Reading a server's tool and prompt lists, at connect and again when the
 * server says they changed (`notifications/tools/list_changed`, and the same
 * for prompts). A changed tool list lands on the connection and, through
 * MCPService's state, in the next request's tool list, where the warm-cache
 * hold (src/tools/toolListHold.ts) decides when it is offered.
 */

export type ListKind = "tools" | "prompts";

/** What of a connection the lists are read into. */
export interface ListTarget {
  config?: { name: string };
  tools: any[];
  prompts: any[];
  warnings: string[];
  /** The warnings about a changed list, replaced by the next change */
  listNotices?: string[];
}

/** Runs one operation against the server's live client, as MCPService does. */
export type ListRunner = <T>(
  operation: (client: ListingClient) => Promise<T>,
) => Promise<T>;

function warnOnce(target: ListTarget, warning: string): void {
  if (!target.warnings.includes(warning)) target.warnings.push(warning);
}

/**
 * What the person is told when the prompts changed: which ones, and which
 * read like instructions (core/context/mcp/mcpListNotices.ts, as in the
 * editor). The last notices go, so repeats do not pile up.
 */
function noteListChange(target: ListTarget, notices: string[]): void {
  for (const old of target.listNotices ?? []) {
    const at = target.warnings.indexOf(old);
    if (at >= 0) target.warnings.splice(at, 1);
  }
  target.listNotices = notices;
  for (const notice of notices) {
    warnOnce(target, notice);
    logger.warn(notice);
  }
}

/**
 * Read one list into the connection; true when it replaced what was there. A
 * failure is a warning on the connection, not an error: the server is still
 * connected, and the list keeps what it had. A reload that names the same
 * definitions, in whatever order, keeps the old list, so nothing that is
 * sent to the model moves.
 */
export async function loadList(
  kind: ListKind,
  target: ListTarget,
  run: ListRunner,
  verb: "load" | "reload" = "load",
  signal?: AbortSignal,
): Promise<boolean> {
  const server = target.config?.name ?? "";
  try {
    const read = kind === "tools" ? listToolsPaged : listPromptsPaged;
    const { items, warning } = await run<{ items: any[]; warning?: string }>(
      (client) => read(client, signal && { signal }),
    );
    // Given up on: the attempt that asked has ended
    if (signal?.aborted) return false;
    if (warning) warnOnce(target, warning);
    if (verb === "load") {
      target[kind] = items;
      return true;
    }
    const notice = listChangeNotice<any>(
      server,
      kind === "tools" ? "tool" : "prompt",
      target[kind],
      items,
      (item) => item.name,
    );
    if (!notice) return false;
    target[kind] = items;
    if (kind === "prompts") {
      const suspicious = suspiciousPromptNotice(server, items);
      noteListChange(target, suspicious ? [notice, suspicious] : [notice]);
    }
    return true;
  } catch (error) {
    if (signal?.aborted) return false;
    const errorMessage = getErrorString(error);
    warnOnce(
      target,
      verb === "reload" && isRequestTimeout(error)
        ? `MCP server ${server} did not answer ${kind}/list in time, so the ${kind} it listed before are kept. Use "Restart server" in /mcp when it answers again.`
        : `Failed to ${verb} ${kind}: ${errorMessage}`,
    );
    logger.warn(`Failed to ${verb} MCP ${kind}`, {
      name: server,
      error: errorMessage,
    });
    return false;
  }
}

/**
 * The first read of a server's lists, inside what is left of its
 * `connectionTimeout`: in the editor that limit covers the connection and
 * the lists together.
 */
export async function loadListsBy(
  target: ListTarget,
  run: ListRunner,
  capabilities: { prompts?: unknown; tools?: unknown } | undefined,
  limit: { deadline: number; ms: number },
): Promise<void> {
  const abort = new AbortController();
  let step = "listing its prompts";
  const read = async () => {
    if (capabilities?.prompts) {
      await loadList("prompts", target, run, "load", abort.signal);
    }
    step = "listing its tools";
    if (capabilities?.tools && !abort.signal.aborted) {
      await loadList("tools", target, run, "load", abort.signal);
    }
  };
  await withTimeout(read(), Math.max(1, limit.deadline - Date.now()), () => {
    abort.abort();
    return new McpConnectTimeoutError(
      target.config?.name ?? "",
      limit.ms,
      step,
    );
  });
}

/** What a changed tool list brings with it: its approval marks. */
interface GatedTools extends ListTarget {
  pendingTools?: unknown;
  pinChanges?: unknown;
}

/**
 * Read a changed tool list and check it against what was approved before any
 * of it is offered: the new definitions and their marks land together.
 * `current` is asked again after the waits, so a replaced or stopped
 * connection is left alone.
 */
export async function reloadGatedTools<T extends GatedTools>(
  connection: T,
  run: ListRunner,
  checkPins: (draft: T) => Promise<void>,
  current: () => boolean,
): Promise<boolean> {
  const draft = { ...connection };
  if (!(await loadList("tools", draft, run, "reload"))) return false;
  await checkPins(draft);
  if (!current()) return false;
  connection.tools = draft.tools;
  connection.pendingTools = draft.pendingTools;
  connection.pinChanges = draft.pinChanges;
  return true;
}

/** A server's lists are read again no sooner than this after the last read. */
export const LIST_RELOAD_MIN_GAP_MS = 2_000;

/**
 * One run at a time. A call made while one is running does not start a second
 * in parallel; it asks for one more run after the current one, however many
 * calls came in, so a burst of notifications ends on the latest list. With
 * `minGapMs`, a server that keeps announcing changes is read at most that
 * often.
 */
export function serialized(
  task: () => Promise<void>,
  minGapMs = 0,
): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  let endedAt = Number.NEGATIVE_INFINITY;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          const wait = endedAt + minGapMs - Date.now();
          if (wait > 0) {
            // Never what keeps a finished run alive
            await new Promise((r) => setTimeout(r, wait).unref?.());
          }
          again = false;
          try {
            await task();
          } finally {
            endedAt = Date.now();
          }
        } while (again);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
}

/** The part of the SDK client the handlers need. */
export interface NotifyingClient {
  setNotificationHandler?: (schema: any, handler: () => Promise<void>) => void;
}

/**
 * Call `onTools` / `onPrompts` when the server announces a change. A client
 * without notification support (the stateless one) is left alone. A handler
 * that throws is logged, never raised into the transport.
 */
export function attachListChangeHandlers(
  client: NotifyingClient,
  handlers: {
    onTools: () => Promise<void>;
    onPrompts: () => Promise<void>;
  },
): void {
  if (typeof client.setNotificationHandler !== "function") return;
  const guarded = (task: () => Promise<void>) => {
    const once = serialized(task, LIST_RELOAD_MIN_GAP_MS);
    return async () => {
      try {
        await once();
      } catch (error) {
        logger.warn("Failed to apply an MCP list change", {
          error: getErrorString(error),
        });
      }
    };
  };
  client.setNotificationHandler(
    ToolListChangedNotificationSchema,
    guarded(handlers.onTools),
  );
  client.setNotificationHandler(
    PromptListChangedNotificationSchema,
    guarded(handlers.onPrompts),
  );
}

/** What of the service a connection's list changes need. */
export interface ListChangeOwner<C> {
  run: ListRunner;
  /** False once the connection was replaced or removed */
  current: () => boolean;
  checkPins: (draft: C) => Promise<void>;
  publish: () => void;
}

/**
 * The server says its tools or prompts changed: read them again, so the next
 * request offers the new set (through the warm-cache hold).
 */
export function watchListChanges<C extends GatedTools & HoldableConnection>(
  client: NotifyingClient,
  connection: C,
  owner: ListChangeOwner<C>,
): void {
  const reload = (kind: ListKind) => async () => {
    // Not while connecting (the first read follows), and not for a connection
    // that has been replaced or stopped
    const live = () => connection.status === "connected" && owner.current();
    if (!live()) return;
    const counted = kind === "tools" && countToolListChange(connection);
    const warned = connection.warnings.length;
    const changed =
      kind === "tools"
        ? await reloadGatedTools(
            connection,
            owner.run,
            owner.checkPins,
            owner.current,
          )
        : await loadList(kind, connection, owner.run, "reload");
    if (counted) counted();
    // Nothing moved: nothing to publish
    if (changed || connection.warnings.length !== warned) owner.publish();
  };
  attachListChangeHandlers(client, {
    onTools: reload("tools"),
    onPrompts: reload("prompts"),
  });
}
