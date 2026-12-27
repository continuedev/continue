import { TOO_LARGE } from "../candidateStore";
import type { EvaluateInput, ToolPolicyResult } from "../evaluate";
import { sinkOfCall, type Sink, type SinkClass } from "./taintSinks";
import type { SecretRead, TaintFact } from "./taintState";

/**
 * The sinks a session that holds only the `secret` label asks on: the ones
 * that send data out. Another local secret read or a write outside the
 * workspace moves nothing off the machine, so a secret alone leaves them be.
 * With any untrusted-content label present every sink asks, as before.
 */
const EGRESS_SINKS: ReadonlySet<SinkClass> = new Set([
  "network-egress",
  "vcs-publish",
  "package-publish",
  "mcp-send",
]);

function secretOnly(taint: TaintFact): boolean {
  return taint.kinds.every((k) => k === "secret");
}

/**
 * The tainted-session rule as a deterministic step after every other check:
 * when untrusted content has entered the session and the call is a sink, an
 * allow becomes an ask. It only raises. A refusal, a floor rule, a protected
 * path and a call that already asks are returned as they are, and no level,
 * rule or reviewer verdict later turns the ask back into an allow (the Auto
 * handler lists `tainted-session` among the sources it cannot move).
 * plans/design/tainted-session.md.
 */
export const TAINTED_SESSION_SOURCE = "tainted-session" as const;

export interface TaintedSessionInput {
  /** Set by the host only when `taintedSessionRule` is `ask` and the session is tainted */
  taint?: TaintFact;
  /**
   * B92: a secret was read in this session. Set by the host whatever
   * `taintedSessionRule` says (taintWiring.ts `taintInput`).
   */
  secretRead?: SecretRead;
}

export function reasonOf(sink: Sink, taint: TaintFact): string {
  const untrusted = taint.kinds.filter((k) => k !== "secret");
  const secret = taint.kinds.includes("secret");
  const what = untrusted.length
    ? `Untrusted content (${untrusted.join(", ")}) entered this session${secret ? " and a secret was read in it" : ""}`
    : "A secret was read in this session";
  return `${what}, and this call can send data out or change state (${sink.class}: ${sink.detail}), so it asks. Acknowledge the content to stop these asks.`;
}

/**
 * Whether the rule applies to a call, without changing a result (the replay
 * uses this). With `taint` given, a session that holds `secret` makes a
 * trusted host an egress too.
 */
export function taintSinkFor(
  input: EvaluateInput,
  taint?: TaintFact,
): Sink | undefined {
  const { tool, toolName, parsedArgs, processedArgs } = input;
  return sinkOfCall({
    toolName,
    parsedArgs,
    tool,
    resolved: processedArgs?.resolvedPath as
      { isWithinWorkspace: boolean; uri?: string } | null | undefined,
    trustedDomains: input.trustedDomains,
    secretHeld: !!taint?.kinds.includes("secret"),
    shell: input.shell,
  });
}

export function applyTaintedSessionRule(
  input: EvaluateInput & TaintedSessionInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  const { taint } = input;
  if (!taint || taint.kinds.length === 0) return result;
  const sink = taintSinkFor(input, taint);
  if (!sink) return result;
  if (secretOnly(taint) && !EGRESS_SINKS.has(sink.class)) return result;
  // Named on every result of a tainted session, so a replay can count the
  // calls the rule would ask on that already ask
  if (result.policy !== "allowedWithoutPermission") {
    return { ...result, taintSink: sink };
  }
  // The allow rule that matched would read as a contradiction beside the new reason
  const { rule: _allowRule, ...rest } = result;
  return {
    ...rest,
    policy: "allowedWithPermission",
    taintSink: sink,
    source: TAINTED_SESSION_SOURCE,
    reason: reasonOf(sink, taint),
  };
}

/**
 * B92, the exfiltration pair: a session that read a secret, then a call that
 * can send data out (a network destination, a push, a publish, or a tool of
 * an MCP server the person has not marked `trusted` in their own
 * permissions.yaml; one the open folder brought never counts as trusted). It
 * does not depend on `taintedSessionRule`.
 *
 * - While the `protect-secrets` check is on it asks the person at every
 *   level, IDGAF included: an allow becomes an ask, and an ask that
 *   Automatic's reviewer could have answered becomes the person's.
 * - With `protect-secrets` off, at any level, the call is left as the rest of
 *   the policy decided it. The IDGAF preset turns it off.
 *
 * A call already refused stays refused.
 */
export const SECRET_EGRESS_SOURCE = "secret-egress" as const;

const SECRET_ONLY: TaintFact = { kinds: ["secret"] };

function sendsTo(sink: Sink): string {
  if (sink.detail === TOO_LARGE) return "send data out";
  if (sink.class === "network-egress") return `send it to ${sink.detail}`;
  if (sink.class === "mcp-send") {
    return `send it to the MCP tool ${sink.detail}`;
  }
  return `send it out with ${sink.detail}`;
}

/** The reason a person and the model are given for the pair. */
export function secretEgressReason(sink: Sink, read: SecretRead): string {
  const was = read.source === TOO_LARGE ? "may have been" : "was";
  const pair = `A secret ${was} read in this session (${read.source}), and this call can ${sendsTo(sink)} (${sink.class})`;
  return `${pair}, so it asks at every level while the Ask before touching credentials check is on.`;
}

/**
 * The B92 step, after every other one. It applies only while the
 * `protect-secrets` check is on, at every level.
 */
export function applySecretEgressRule(
  input: EvaluateInput & TaintedSessionInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  const read = input.secretRead;
  if (!read) return result;
  // A tool the person switched off stays off, as it would anyway
  if (input.basePolicy === "disabled") return result;
  // The protect-secrets check is the person's choice (a preset sets it)
  if (input.approval?.builtin?.["protect-secrets"] === false) return result;
  const sink = taintSinkFor(input, SECRET_ONLY);
  if (!sink || !EGRESS_SINKS.has(sink.class)) return result;
  // A server the person trusts in their own permissions.yaml is theirs to
  // send to; one the open folder brought never counts as trusted
  if (
    sink.class === "mcp-send" &&
    input.tool?.mcpServerTrusted &&
    !input.tool.mcpFromWorkspace
  ) {
    return result;
  }
  // A refusal stays as it is
  if (result.policy === "disabled") {
    return { ...result, taintSink: result.taintSink ?? sink };
  }
  const reason = secretEgressReason(sink, read);
  if (result.policy === "allowedWithoutPermission") {
    // The allow rule that matched would read as a contradiction beside the new reason
    const { rule: _rule, ...rest } = result;
    return {
      ...rest,
      policy: "allowedWithPermission",
      source: SECRET_EGRESS_SOURCE,
      taintSink: sink,
      reason,
    };
  }
  // Already an ask: it becomes the person's (no reviewer answers it), and
  // what else made it ask is kept after the pair's reason
  return {
    ...result,
    source: SECRET_EGRESS_SOURCE,
    taintSink: sink,
    reason: result.reason ? `${reason} ${result.reason}` : reason,
  };
}
