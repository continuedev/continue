import type {
  InternalMcpOptions,
  MCPServerHealth,
  MCPServerStatus,
} from "../..";
import {
  HIDDEN_VALUE,
  maskUrlForDisplay,
  QUERY_CREDENTIAL,
  secretLookingArgs,
} from "../../config/mcpWizard/valueHints";
import { maskCommandForDisplay } from "../../tools/permissions/displayMask";
import { scrubForDisk } from "../../util/secretScan";
import type { MCPManagerSingleton, McpShownState } from "./MCPManagerSingleton";
import { knownValueMatcher } from "../../util/secretScan/knownValues";
import { MCP_HEALTH_ERROR_MAX } from "./mcpHealth";

/**
 * A server's status as the settings page gets it. The status carries the
 * server's rendered options, and the page reads only some of them: what it
 * never reads is left out, so a rendered credential is not in the webview
 * for no reason.
 *
 * Left out: `apiKey`, the OAuth client secret, every environment variable
 * value (`env`) and `requestOptions` as a whole (header values, proxy URLs
 * with a password, client certificate passphrases). An environment value or
 * a header value can be a secret whatever it is called.
 *
 * Sent instead: `envNames` and `headerNames`, the names alone. "Copy to..."
 * for a server this page cannot write starts its draft from them, with the
 * values left empty for the person to fill in (`draftFromStatus` in gui
 * McpServerCard.tsx). A server this page can write is copied through
 * `mcp/getDraft`, which holds its credentials in core.
 *
 * Masked, with the rule the wizard shows a pasted command by: the command,
 * its arguments, its folder and the address. A token passed as `--token X`, a
 * key in an `?api_key=` query or a password in the address is hidden, and
 * `maskedArgs` lists which arguments were hidden so a copy starts them empty.
 * The error and info text is scrubbed too: a failed connection can echo the
 * address or a response with the key in it.
 */
export function mcpStatusForWebview(status: MCPServerStatus): MCPServerStatus {
  const out = { ...status } as MCPServerStatus & {
    apiKey?: string;
    oauth?: { clientSecret?: string };
    client?: unknown;
  };
  const known = knownValuesOf(status);
  delete out.apiKey;
  delete out.client;
  if (out.oauth) {
    const { clientSecret: _clientSecret, ...oauth } = out.oauth;
    out.oauth = oauth;
  }
  const env = "env" in out ? out.env : undefined;
  if (env) out.envNames = Object.keys(env);
  if ("env" in out) delete out.env;
  const headers = out.requestOptions?.headers;
  if (headers) out.headerNames = Object.keys(headers);
  delete out.requestOptions;

  if ("command" in out) {
    out.command = maskCommandForDisplay(out.command);
    if (out.cwd) out.cwd = maskCommandForDisplay(out.cwd);
    if (out.envFile) out.envFile = maskCommandForDisplay(out.envFile);
    if (out.args) {
      const hidden = secretLookingArgs(out.args);
      if (hidden.length) {
        const at = new Set(hidden);
        out.maskedArgs = hidden;
        out.args = out.args.map((a, i) => {
          if (!at.has(i)) return a;
          const shown = maskCommandForDisplay(a);
          return shown === a ? HIDDEN_VALUE : shown;
        });
      }
    }
  }
  if ("url" in out && typeof out.url === "string") {
    out.url = maskUrlForDisplay(out.url);
  }
  const scrub = textScrubber(known);
  out.errors = (status.errors ?? []).map(scrub);
  out.infos = (status.infos ?? []).map(scrub);
  if (status.health) out.health = scrubHealth(status.health, scrub);
  return out;
}

function textScrubber(known: ReturnType<typeof knownValueMatcher>) {
  return (text: string) =>
    scrubForDisk(maskCommandForDisplay(text), "at-rest", { known });
}

function scrubHealth(
  health: MCPServerHealth,
  scrub: (text: string) => string,
): MCPServerHealth {
  if (health.lastError === undefined) return health;
  // Scrubbed first and cut after: a cut secret would no longer be recognised
  const text = scrub(health.lastError);
  return {
    ...health,
    lastError:
      text.length > MCP_HEALTH_ERROR_MAX
        ? `${text.slice(0, MCP_HEALTH_ERROR_MAX)}…`
        : text,
  };
}

/** Every server's state of now, scrubbed: what `mcp/states` carries. */
export function mcpShownStatesForWebview(
  manager: Pick<MCPManagerSingleton, "shownStates" | "getConnection">,
): McpShownState[] {
  return manager
    .shownStates()
    .map((shown) =>
      mcpShownStateForWebview(
        shown,
        manager.getConnection(shown.id)?.options ?? ({} as InternalMcpOptions),
      ),
    );
}

/**
 * A server's state of now (MCPManagerSingleton.shownStates) as the settings
 * page gets it between config loads: the same scrub as the status itself,
 * with the values `options` gave the connection (its key, its environment,
 * its headers) looked for in every message and in the last error.
 */
export function mcpShownStateForWebview<
  T extends { errors: string[]; infos: string[]; health: MCPServerHealth },
>(shown: T, options: InternalMcpOptions): T {
  const scrub = textScrubber(knownValuesOf(options as MCPServerStatus));
  return {
    ...shown,
    errors: shown.errors.map(scrub),
    infos: shown.infos.map(scrub),
    health: scrubHealth(shown.health, scrub),
  };
}

/** The values the connection was given, to find them again in its own messages. */
function knownValuesOf(status: MCPServerStatus) {
  const values: string[] = [];
  const s = status as MCPServerStatus & {
    apiKey?: string;
    oauth?: { clientSecret?: string };
    env?: Record<string, string>;
  };
  if (s.apiKey) values.push(s.apiKey);
  if (s.oauth?.clientSecret) values.push(s.oauth.clientSecret);
  values.push(...Object.values(s.env ?? {}));
  for (const v of Object.values(s.requestOptions?.headers ?? {})) {
    values.push(v, v.replace(/^(?:Bearer|Basic|Token)\s+/i, ""));
  }
  if ("args" in s && s.args) {
    for (const i of secretLookingArgs(s.args)) values.push(s.args[i]);
  }
  if ("url" in s && typeof s.url === "string") {
    for (const m of s.url.matchAll(QUERY_CREDENTIAL)) {
      values.push(m[3]);
      try {
        values.push(decodeURIComponent(m[3]));
      } catch {
        // keep the raw form
      }
    }
  }
  return knownValueMatcher(values.filter((v) => typeof v === "string"));
}
