/**
 * What the agent was told at the start of a request about commands it started
 * in the background that ended (core/util/boundaryReports.ts). Shown apart
 * from the person's own messages, folded to one line.
 */
export function BoundaryReportNotice({ text }: { text: string }) {
  const first = text.split("\n").find((l) => l && !l.startsWith("<")) ?? "";
  return (
    <details
      className="mx-1 my-2 rounded border border-input bg-input px-3 py-1.5 text-2xs text-description"
      data-testid="boundary-report"
    >
      <summary className="cursor-pointer select-none">
        Told to the agent:{" "}
        {first.replace(/\. The person did not write this.*$/, "")}
      </summary>
      <pre className="mt-1 max-h-48 overflow-auto font-mono text-2xs whitespace-pre-wrap text-description-muted">
        {text}
      </pre>
    </details>
  );
}
