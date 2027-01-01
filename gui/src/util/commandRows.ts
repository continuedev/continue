import type { CommandSummary } from "core/util/commandSummary";
import { clock, stateChip } from "core/util/backgroundNotice";
import { isTold, toldKeys } from "core/util/boundaryReports";

/** Finished commands stay in the list this long. */
export const FINISHED_LISTED_MS = 5 * 60 * 1000;

/**
 * The rows of this session: the background commands core listed for it,
 * running ones first (oldest first), then the finished ones that ended
 * within FINISHED_LISTED_MS, newest first. Core already includes a
 * subagent run's commands, whose tool calls are not in the parent history.
 * Another session in the same window shows none of these.
 */
export function sessionRows(
  all: readonly CommandSummary[],
  now: number,
): CommandSummary[] {
  const mine = all.filter((c) => c.background);
  const running = mine
    .filter((c) => c.state === "running")
    .sort((a, b) => a.startedAt - b.startedAt);
  const done = mine
    .filter(
      (c) =>
        c.state !== "running" &&
        now - (c.endedAt ?? c.startedAt) <= FINISHED_LISTED_MS,
    )
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  return [...running, ...done];
}

export { clock };

/** The state chip: plain words (the same as the terminal's /jobs). */
export function stateLabel(c: CommandSummary): string {
  return stateChip(c.state, c.exitCode);
}

/** The count for the toolbar: commands running now. */
export function runningCount(rows: readonly CommandSummary[]): number {
  return rows.filter((c) => c.state === "running").length;
}

/**
 * Rows that ended, the agent has not been told, and the history has no report
 * for: the idle line offers them. `told` is `toldKeys(history)`, `made` is
 * `callGenerations(history)`.
 */
export function untoldRows(
  rows: readonly CommandSummary[],
  told: ReadonlySet<string>,
  made: ReadonlyMap<string, number> = new Map(),
): CommandSummary[] {
  return rows.filter(
    (c) =>
      c.state !== "running" &&
      c.untold &&
      !isTold(told, {
        kind: "command-ended",
        key: c.toolCallId,
        generation: made.get(c.toolCallId) ?? 1,
      }),
  );
}

export { toldKeys };
