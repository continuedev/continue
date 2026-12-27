/**
 * The key a boundary report is told under, `kind:id:generation`, read back
 * from the history (core/util/boundaryReports.ts). No node imports: the
 * webview builds it too.
 */

export type BoundaryReportKind = "command-ended" | "subagent-report";

export interface ReportIdentity {
  kind: BoundaryReportKind;
  /** Unique within its kind for the session (tool call id, job id, run id). */
  key: string;
  /** Which run of that key: 1, and one more for each restart or reuse. */
  generation?: number;
}

export const reportKey = (r: ReportIdentity): string =>
  `${r.kind}:${r.key}:${r.generation ?? 1}`;

/**
 * Whether `told` covers this report. A key with no generation, as older
 * histories have it, covers generation 1.
 */
export function isTold(
  told: ReadonlySet<string>,
  report: ReportIdentity,
): boolean {
  return (
    told.has(reportKey(report)) ||
    ((report.generation ?? 1) === 1 && told.has(`${report.kind}:${report.key}`))
  );
}

/** How many times the history made each tool call id: its generation. */
export function callGenerations(
  history: readonly { message: { role: string; toolCalls?: unknown } }[],
): Map<string, number> {
  const made = new Map<string, number>();
  for (const { message } of history) {
    if (message.role !== "assistant") continue;
    for (const call of (message.toolCalls ?? []) as { id?: string }[]) {
      if (call.id) made.set(call.id, (made.get(call.id) ?? 0) + 1);
    }
  }
  return made;
}
