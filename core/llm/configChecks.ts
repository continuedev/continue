/**
 * Settings that disagree with what the model's server says, or with what it
 * was seen to do: one plain sentence each, with what to change. Pure: the
 * facts come from serverFacts.ts and measuredCapacity.ts.
 *
 * Nothing here edits the person's config. Where a value would fail requests
 * (a window larger than the server's), the window used for requests is
 * lowered and the sentence says so; everything else is advice.
 *
 * Each check has an `id` that holds the values it is about, so a dismissed
 * check comes back only when one of them changes.
 */
import type { StoredServerFacts } from "./serverFactsStore.js";

export type CheckSeverity = "error" | "warning" | "info";

export interface ConfigCheck {
  id: string;
  severity: CheckSeverity;
  text: string;
}

export interface ConfigCheckInput {
  model: string;
  /** `host:port` of the server, for the sentence. */
  endpoint?: string;
  configured: {
    contextLength?: number;
    maxTokens?: number;
    /** `capabilities: [tool_use]` written (true), or turned off (false). */
    tools?: boolean;
    images?: boolean;
  };
  server?: StoredServerFacts;
  /** The size the server ran out of room at, while it is remembered. */
  capacity?: {
    limit: number;
    failedAt: number;
    readOn: string;
    expires: string;
  };
  /** Nobody configured, reported or published a window. */
  windowUnknown?: boolean;
  /** The window requests are planned with. */
  contextLength?: number;
}

const n = (v: number) => v.toLocaleString("en-US");

/** The checks for one model, most severe first. */
export function configChecks(i: ConfigCheckInput): ConfigCheck[] {
  const out: ConfigCheck[] = [];
  const facts = i.server?.facts;
  const at = i.endpoint ? ` at ${i.endpoint}` : "";
  const serverWindow = facts?.contextLength?.value;
  const cfgWindow = i.configured.contextLength;
  const cfgMax = i.configured.maxTokens;

  if (cfgWindow !== undefined && serverWindow !== undefined) {
    if (cfgWindow > serverWindow) {
      out.push({
        id: `window-above-server:${cfgWindow}:${serverWindow}`,
        severity: "error",
        text: `contextLength is ${n(cfgWindow)} but the server${at} runs ${i.model} with ${n(serverWindow)}; requests past that would be refused, so ${n(serverWindow)} is used. Set contextLength to ${n(serverWindow)} or remove it.`,
      });
    } else if (cfgWindow < serverWindow) {
      out.push({
        id: `window-below-server:${cfgWindow}:${serverWindow}`,
        severity: "info",
        text: `contextLength is ${n(cfgWindow)}; the server${at} allows ${n(serverWindow)}. Remove contextLength to use the full window, or keep it to stay smaller on purpose.`,
      });
    }
  }

  if (i.capacity && cfgWindow !== undefined && cfgWindow > i.capacity.limit) {
    out.push({
      id: `window-above-capacity:${cfgWindow}:${i.capacity.limit}`,
      severity: "warning",
      text: `contextLength is ${n(cfgWindow)} but this server ran out of room at ${n(i.capacity.failedAt)} on ${i.capacity.readOn}; Continuous plans for ${n(i.capacity.limit)} until ${i.capacity.expires}. Apply the configured window in the context meter, or Clear the measurement in model settings, if the server now has more memory.`,
    });
  }

  const window = serverWindow ?? cfgWindow ?? i.contextLength;
  if (cfgMax !== undefined && window !== undefined && cfgMax > window) {
    out.push({
      id: `max-above-window:${cfgMax}:${window}`,
      severity: "error",
      text: `maxTokens is ${n(cfgMax)}, larger than the ${n(window)} window; the server will refuse requests. Lower maxTokens or remove it.`,
    });
  } else if (
    facts?.outputLimit?.value === "server-fills" &&
    cfgMax !== undefined
  ) {
    if (
      window !== undefined &&
      cfgMax < 2048 &&
      cfgMax < window / 100 &&
      facts.tools?.value !== false
    ) {
      out.push({
        id: `max-tiny:${cfgMax}:${window}`,
        severity: "warning",
        text: `maxTokens is ${n(cfgMax)} on a ${n(window)} window; tool calls and edits will be cut off. Remove maxTokens (this server needs none) or raise it.`,
      });
    } else {
      out.push({
        id: `max-on-filling-server:${cfgMax}`,
        severity: "info",
        text: `maxTokens ${n(cfgMax)} is sent to a server that needs no limit; replies stop at ${n(cfgMax)} tokens. Remove it to let the server decide.`,
      });
    }
  }

  const serverTools = facts?.tools?.value;
  if (i.configured.tools !== undefined && serverTools !== undefined) {
    if (i.configured.tools && !serverTools) {
      out.push({
        id: `tools-not-in-template:${i.model}`,
        severity: "warning",
        text: `capabilities lists tool_use, but the server's chat template for ${i.model} has no tool calls. Remove tool_use or check the server's chat template.`,
      });
    }
  }
  const serverImages = facts?.images?.value;
  if (i.configured.images === true && serverImages === false) {
    out.push({
      id: `images-not-loaded:${i.model}`,
      severity: "warning",
      text: `Image input is on, but the server${at} reports no vision model loaded; images will be refused. Turn image input off or load a projector.`,
    });
  }
  if (i.windowUnknown && !facts?.contextLength && i.contextLength) {
    out.push({
      id: `window-assumed:${i.contextLength}`,
      severity: "info",
      text: `No window is reported or configured for ${i.model}; Continuous assumes ${n(i.contextLength)}. Set contextLength, or start the server so it can be asked.`,
    });
  }

  const rank: Record<CheckSeverity, number> = { error: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
