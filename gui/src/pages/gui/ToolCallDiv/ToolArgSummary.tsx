import { cardBodyKeys, toolArgRows } from "./toolArgRows";

export function ToolArgSummary({
  args,
  alreadyShown,
  functionName,
  status,
}: {
  args: unknown;
  alreadyShown?: string;
  functionName?: string;
  status?: string;
}) {
  // While arguments stream, the progress line is the summary; once they are
  // complete the leftover arguments belong on the card.
  if (status === "generating") return null;
  const rows = toolArgRows(args, alreadyShown, cardBodyKeys(functionName));
  if (rows.length === 0) return null;
  return (
    <dl
      className="mt-1 mb-0 ml-6 flex min-w-0 flex-col gap-0.5 text-xs"
      data-testid="tool-arg-summary"
    >
      {rows.map((row) => (
        <div key={row.key} className="flex min-w-0 flex-wrap gap-x-1.5">
          <dt className="text-description">{row.key}:</dt>
          <dd className="m-0 min-w-0">
            <code className="font-mono break-all whitespace-pre-wrap text-foreground">
              {row.value}
            </code>
          </dd>
        </div>
      ))}
    </dl>
  );
}
