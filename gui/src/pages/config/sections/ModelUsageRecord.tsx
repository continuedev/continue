import {
  describeModelRecord,
  type IoSnapshot,
  type ModelIoRow,
  UNSPECIFIED,
} from "core/llm/ioRecord";
import { useContext, useEffect, useRef, useState } from "react";
import { Card } from "../../../components/ui";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { isPanelVisible } from "../../../util/panelVisibility";

/** The record is read again this often while the view is mounted, no faster. */
export const RECORD_REFRESH_MS = 1_000;

const COLUMNS: { head: string; cell: (row: ModelIoRow) => string }[] = [
  { head: "Requests", cell: (r) => r.requests },
  { head: "Failed", cell: (r) => r.failures },
  { head: "Retries", cell: (r) => r.retries },
  { head: "Tokens in", cell: (r) => r.tokensIn },
  { head: "Tokens out", cell: (r) => r.tokensOut },
  {
    head: "Output rate",
    cell: (r) =>
      r.outputRateLast === UNSPECIFIED
        ? UNSPECIFIED
        : `average ${r.outputRateAverage}, last ${r.outputRateLast}`,
  },
  {
    head: "First token",
    cell: (r) =>
      r.firstTokenLast === UNSPECIFIED
        ? UNSPECIFIED
        : `average ${r.firstTokenAverage}, last ${r.firstTokenLast}`,
  },
  { head: "Prompt read", cell: (r) => r.promptRate },
];

/**
 * "Usage and speed" on the Models settings page: what went to and came from
 * each model since the editor started (core/llm/ioRecord.ts). Core keeps the
 * record in memory only; this view asks for it once a second while it is
 * mounted and keeps nothing itself. A value that was never reported says
 * "unspecified", and an estimate says "about". `onStatus` is told what was
 * read, for the header of the fold this sits in.
 */
export function ModelUsageRecord({
  onStatus,
}: {
  onStatus?: (snapshot: IoSnapshot) => void;
} = {}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [snapshot, setSnapshot] = useState<IoSnapshot>();
  const shown = useRef("");

  useEffect(() => {
    let gone = false;
    const read = async () => {
      // A hidden panel shows nothing: it does not ask
      if (!isPanelVisible()) return;
      try {
        const res = await ideMessenger.request("ioMonitor/record", undefined);
        if (gone || res.status !== "success") return;
        // Nothing new renders nothing: the page is not redrawn each second
        const text = JSON.stringify(res.content);
        if (text === shown.current) return;
        shown.current = text;
        setSnapshot(res.content);
        onStatus?.(res.content);
      } catch {
        // not shown: the last record read stays
      }
    };
    void read();
    const id = setInterval(() => void read(), RECORD_REFRESH_MS);
    return () => {
      gone = true;
      clearInterval(id);
    };
    // onStatus is a state setter of the page
  }, [ideMessenger]);

  if (!snapshot) return null;
  const rows = snapshot.models.map(describeModelRecord);

  return (
    <Card>
      <section data-testid="usage-record">
        <p
          data-testid="usage-record-note"
          className="mt-0 mb-2 text-xs text-description"
        >
          Requests to each model since the editor started, as counts, sizes and
          times. Kept in memory only: nothing is written to disk, no prompt or
          reply is held, and it is empty again after a restart. A rate is in
          tokens per second; “about” marks an estimate from the characters
          received, and “unspecified” a value the provider did not report.
        </p>
        {rows.length === 0 ? (
          <p
            data-testid="usage-record-empty"
            className="my-0 text-xs text-description"
          >
            No model request since the editor started.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">
                Usage and speed per model since the editor started
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="py-1 pr-3 font-semibold">
                    Model
                  </th>
                  {COLUMNS.map((c) => (
                    <th
                      key={c.head}
                      scope="col"
                      className="py-1 pr-3 font-semibold whitespace-nowrap"
                    >
                      {c.head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.key}
                    className="border-0 border-t border-solid border-border align-top"
                  >
                    <th scope="row" className="py-1 pr-3 font-normal">
                      {row.name}
                    </th>
                    {COLUMNS.map((c) => (
                      <td key={c.head} className="py-1 pr-3">
                        {c.cell(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </Card>
  );
}
