import type { MCPConnectionStatus, MCPServerHealth } from "../..";

/**
 * A server's state in the person's words: one sentence, the same in the
 * settings card and in `cn`'s `/mcp` but for the name of the action that
 * starts a server again. Every number in it comes from the
 * times core recorded (MCPServerHealth), measured against `now`.
 */

/** A length of time as it is said: "8 s", "3 min", "2 h" */
export function mcpDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

/** A short time such as a call's: "180 ms", "2.4 s", then as mcpDuration */
export function mcpElapsed(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  return mcpDuration(ms);
}

function heldPart(
  health: MCPServerHealth | undefined,
  now: number,
): string | undefined {
  const until = health?.toolsHeldUntil;
  return until !== undefined && until > now
    ? `its tools stay offered for ${mcpDuration(until - now)} more`
    : undefined;
}

/** " Last error 8 s ago: <its first line>", or nothing when there was none */
function lastErrorPart(
  health: MCPServerHealth | undefined,
  now: number,
): string {
  if (health?.lastError === undefined) return "";
  const at = health.lastErrorAt;
  const when = at !== undefined ? ` ${mcpDuration(now - at)} ago` : "";
  return ` Last error${when}: ${health.lastError.split("\n", 1)[0]}`;
}

/**
 * The sentence for a state that needs one. Nothing for a server that is
 * connected, off, or that was never started: the label says it all.
 */
export function mcpStateSentence(
  status: MCPConnectionStatus | "idle",
  health: MCPServerHealth | undefined,
  now: number = Date.now(),
  /** What the surface calls the action that starts the server again */
  restart: string = "Reload",
): string | undefined {
  const lostAt = health?.lastDisconnectedAt;
  const held = heldPart(health, now);
  const lost =
    lostAt !== undefined
      ? `Disconnected ${mcpDuration(now - lostAt)} ago.`
      : undefined;
  if (status === "reconnecting") {
    const plan = health?.reconnect;
    const trying = plan
      ? `Starting it again, try ${plan.attempt} of ${plan.of}${
          plan.at !== undefined
            ? ` in ${mcpDuration(Math.max(0, plan.at - now))}`
            : ", now"
        }`
      : "Connecting again";
    return `${lost ?? "Disconnected."} ${trying}; ${held ?? "its tools are not offered until it is back"}.${lastErrorPart(health, now)}`;
  }
  if (status === "error") {
    if (!lost) {
      const since = health?.since;
      const when =
        since !== undefined ? ` ${mcpDuration(now - since)} ago` : "";
      return `Could not connect${when}. Its tools are not offered. ${restart} tries again.`;
    }
    return `${lost} ${restart} starts it again; ${held ?? "its tools are not offered until then"}.`;
  }
  if (status === "connecting" && health?.since !== undefined) {
    return `Connecting for ${mcpDuration(now - health.since)}.`;
  }
  return undefined;
}
