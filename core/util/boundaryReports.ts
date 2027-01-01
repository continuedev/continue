/**
 * Reports that reach the agent at the next turn boundary: a new user message
 * at the start of the next request, after the earlier messages are fixed.
 * Nothing is ever edited into a message already sent (the request prefix and
 * the prompt cache depend on it).
 *
 * This is the one place that says what a boundary is (`atBoundary`), how
 * reports are coalesced into one message (`reportMessage`), and which were
 * already delivered (`toldKeys`: read back from the history, so delivery is
 * exactly once, per session, and survives a resume with nothing stored beside
 * the session). A report's key is `kind:id:generation`, so a restarted job or
 * a reused id is told again. Today's kind is `command-ended`. A background subagent's
 * report (SES5, PD-8) is one more kind: its producer makes a `BoundaryReport`
 * with `kind: "subagent-report"`, a key (the subagent's run id) and its text,
 * and calls the same delivery; nothing else here changes.
 *
 * No node imports: the webview builds it too.
 */
import { type EndedCommand, renderEndNotice } from "./backgroundNotice";
import {
  type BoundaryReportKind,
  isTold,
  reportKey,
  type ReportIdentity,
} from "./reportKeys";

export { callGenerations, isTold, reportKey } from "./reportKeys";
export type { BoundaryReportKind } from "./reportKeys";
/** `metadata.source` of the message that carries reports. */
export const BOUNDARY_REPORT_SOURCE = "background-commands";

export interface BoundaryReport extends ReportIdentity {
  /** `command-ended`: what ended. */
  command?: EndedCommand;
  /** Other kinds: the text, already worded and bounded by its producer. */
  text?: string;
}

export function commandReports(
  ended: readonly EndedCommand[],
): BoundaryReport[] {
  return ended.map((command) => ({
    kind: "command-ended",
    key: command.key,
    generation: command.generation ?? 1,
    command,
  }));
}

/**
 * Whether a request about to be built is at a boundary where a report may be
 * added: the history ends in a message the person typed or in tool results,
 * never in an assistant message that still has tool calls to run or answers.
 */
export function atBoundary(
  history: readonly { message: { role: string } }[],
): boolean {
  const role = history.at(-1)?.message.role;
  return role === "user" || role === "tool";
}

/** Several reports as one message: commands together, then the other kinds. */
export function renderReports(reports: readonly BoundaryReport[]): string {
  const commands = reports.flatMap((r) => (r.command ? [r.command] : []));
  const parts: string[] = [];
  if (commands.length) parts.push(renderEndNotice(commands));
  for (const r of reports) if (!r.command && r.text) parts.push(r.text);
  return parts.join("\n\n");
}

/** The user message that carries reports, with the keys it told. */
export function reportMessage(reports: readonly BoundaryReport[]) {
  return {
    role: "user" as const,
    content: renderReports(reports),
    metadata: {
      source: BOUNDARY_REPORT_SOURCE,
      keys: reports.map(reportKey),
    },
  };
}

export function isBoundaryReport(message: {
  role: string;
  metadata?: Record<string, unknown>;
}): boolean {
  return (
    message.role === "user" &&
    message.metadata?.source === BOUNDARY_REPORT_SOURCE
  );
}

/** The keys (`kind:id:generation`) of every report the history already carries. */
export function toldKeys(
  history: readonly {
    message: { role: string; metadata?: Record<string, unknown> };
  }[],
): Set<string> {
  const told = new Set<string>();
  for (const item of history) {
    if (!isBoundaryReport(item.message)) continue;
    const keys = item.message.metadata?.keys;
    if (Array.isArray(keys)) {
      for (const k of keys) if (typeof k === "string") told.add(k);
    }
  }
  return told;
}

/** The reports the history has not told yet. */
export function untold(
  reports: readonly BoundaryReport[],
  history: readonly {
    message: { role: string; metadata?: Record<string, unknown> };
  }[],
): BoundaryReport[] {
  const told = toldKeys(history);
  return reports.filter((r) => !isTold(told, r));
}

/** One line for a screen that shows the report folded: what the agent was told. */
export function reportSummaryLine(message: {
  metadata?: Record<string, unknown>;
}): string {
  const keys = message.metadata?.keys;
  const kinds = Array.isArray(keys)
    ? keys.filter((k): k is string => typeof k === "string")
    : [];
  const commands = kinds.filter((k) => k.startsWith("command-ended:")).length;
  const others = kinds.length - commands;
  const parts: string[] = [];
  if (commands) {
    parts.push(
      `${commands} background command${commands === 1 ? "" : "s"} ended`,
    );
  }
  if (others) parts.push(`${others} other report${others === 1 ? "" : "s"}`);
  return `Told the agent: ${parts.join(", ") || "a report"}`;
}
