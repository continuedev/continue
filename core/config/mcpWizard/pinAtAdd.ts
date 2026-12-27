import type { MCPServer } from "@continuedev/config-yaml";

import type { InternalMcpOptions } from "../..";
import {
  getToolPinStore,
  launchSpec,
  pinKey,
  sha256Hex,
  toolParts,
  type PersistedPin,
} from "../../context/mcp/mcpToolPins";
import {
  canonicalJson,
  hashToolDefinition,
  type McpToolDefinition,
  type ToolPinStore,
} from "../../context/mcp/toolPinning";
import { convertYamlMcpConfigToInternalMcpOptions } from "../yaml/yamlToContinueConfig";

import type { McpServerScope } from "./manageMcpServers";
import type { McpServerDraft } from "./types";

/*
  MCPW16: pin at Add. The tools the test connection listed, and the way the
  server is started or reached, are recorded as approved when the person adds
  the server and says so. A tool the server lists later, or changes, waits
  for approval (context/mcp/mcpToolPins.ts). Nothing is recorded for a
  definition that was not the one tested.
*/

export interface TestedTools {
  tools: McpToolDefinition[];
  /** Names whose text reads like instructions: never approved unread. */
  flagged: string[];
}

export interface ApprovedAtAdd {
  tools: string[];
  /** Listed by the test and left to be approved on the server's card. */
  waiting: string[];
}

const TTL_MS = 60 * 60 * 1000;
const MAX = 50;

/** What makes two drafts the same server: not its name or its time limits. */
function signature(draft: McpServerDraft): string {
  const { name, connectionTimeoutMs, toolTimeoutMs, ...launch } = draft;
  return sha256Hex(canonicalJson(launch));
}

/** The definitions of recent tests, kept in core: the page never holds them. */
export class TestedDefinitions {
  private kept = new Map<string, TestedTools & { at: number }>();
  constructor(private now: () => number = Date.now) {}

  remember(draft: McpServerDraft, tested: TestedTools): void {
    const key = signature(draft);
    this.kept.delete(key);
    if (this.kept.size >= MAX) {
      this.kept.delete(this.kept.keys().next().value!);
    }
    this.kept.set(key, { ...tested, at: this.now() });
  }

  find(draft: McpServerDraft): TestedTools | undefined {
    const found = this.kept.get(signature(draft));
    return found && this.now() - found.at <= TTL_MS ? found : undefined;
  }
}

/**
 * Write the approval for a server just saved, replacing whatever an earlier
 * server of the same name left. The launch is taken from the saved entry the
 * way the config loader reads it, with its secrets filled in.
 */
export async function pinAddedServer(args: {
  entry: Record<string, unknown>;
  scope: McpServerScope;
  tested: TestedTools;
  secret: (name: string) => Promise<string | undefined>;
  store?: ToolPinStore;
}): Promise<ApprovedAtAdd> {
  let missing = false;
  const fill = async (value: unknown): Promise<unknown> => {
    if (Array.isArray(value)) return Promise.all(value.map(fill));
    if (typeof value !== "string") return value;
    let out = value;
    for (const m of value.matchAll(/\$\{\{\s*secrets\.(\w+)\s*\}\}/g)) {
      const stored = await args.secret(m[1]);
      if (stored === undefined) missing = true;
      else out = out.replace(m[0], () => stored);
    }
    return out;
  };
  const rendered = { ...args.entry };
  for (const key of ["command", "args", "url"]) {
    if (key in rendered) rendered[key] = await fill(rendered[key]);
  }
  if (missing) throw new Error("a secret of this server has no value yet");

  const options: InternalMcpOptions = {
    ...convertYamlMcpConfigToInternalMcpOptions(
      rendered as unknown as MCPServer,
    ),
    configSource: args.scope === "project" ? "workspace" : "user",
  };
  const flagged = new Set(args.tested.flagged);
  const approved = args.tested.tools.filter((t) => !flagged.has(t.name));
  const record: PersistedPin = {
    serverId: pinKey(options),
    tools: Object.fromEntries(
      approved.map((t) => [t.name, hashToolDefinition(t, sha256Hex)]),
    ),
    parts: Object.fromEntries(approved.map((t) => [t.name, toolParts(t)])),
    launch: launchSpec(options),
    approvedAt: new Date().toISOString(),
  };
  await (args.store ?? getToolPinStore()).set(record);
  return {
    tools: approved.map((t) => t.name),
    waiting: args.tested.tools
      .filter((t) => flagged.has(t.name))
      .map((t) => t.name),
  };
}
