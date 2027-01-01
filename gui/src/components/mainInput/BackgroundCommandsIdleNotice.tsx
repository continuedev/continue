import { idleLine } from "core/util/backgroundNotice";
import { callGenerations, toldKeys } from "core/util/boundaryReports";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSessionCommands } from "../../hooks/useSessionCommands";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { hasUnansweredToolCall } from "../../redux/thunks/backgroundReports";
import { pinToShown } from "../../redux/thunks/sendSessionInput";
import { tellAgentOfCommands } from "../../redux/thunks/tellAgentOfCommands";
import { untoldRows } from "../../util/commandRows";

/**
 * Above the input, while the agent is idle and a command it started in the
 * background has ended and the agent has not been told: one line, with
 * "Tell the agent" (starts a turn on the report) and "Dismiss" (hides the
 * line; the agent is still told at the next message). With
 * `ui.wakeOnBackgroundCommandEnd` on, the turn starts without the click and
 * the line does not show.
 */
export function BackgroundCommandsIdleNotice() {
  const dispatch = useAppDispatch();
  const rows = useSessionCommands();
  const history = useAppSelector((s) => s.session.history);
  // Busy also while a call waits for the person's approval, or runs: the
  // report then goes with the request that answers it
  const busy = useAppSelector(
    (s) => s.session.isStreaming || hasUnansweredToolCall(s.session.history),
  );
  const wake = useAppSelector(
    (s) => s.config.config.ui?.wakeOnBackgroundCommandEnd === true,
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const pending = useMemo(
    () => untoldRows(rows, toldKeys(history), callGenerations(history)),
    [rows, history],
  );
  const shown = pending.filter((r) => !dismissed.has(r.toolCallId));
  const woke = useRef(new Set<string>());

  useEffect(() => {
    if (!wake || busy || pending.length === 0) return;
    const fresh = pending.filter((r) => !woke.current.has(r.toolCallId));
    if (fresh.length === 0) return;
    fresh.forEach((r) => woke.current.add(r.toolCallId));
    // The session whose command ended: the report and its turn stay in it
    void dispatch(pinToShown(tellAgentOfCommands()));
  }, [wake, busy, pending, dispatch]);

  if (busy || wake || shown.length === 0) return null;
  const line = idleLine(
    shown.map((r) => ({
      command: r.command,
      kind: r.state === "running" ? "unknown" : r.state,
      exitCode: r.exitCode,
    })),
  );
  return (
    <div
      role="status"
      className="mx-1 my-1 flex min-w-0 items-center gap-2 rounded border border-solid border-border px-2 py-1 text-xs"
      data-testid="background-commands-idle"
    >
      <span className="min-w-0 flex-1 truncate" title={line}>
        {line}
      </span>
      <button
        type="button"
        className="flex-shrink-0 cursor-pointer rounded border border-solid border-border bg-transparent px-1.5 text-2xs text-foreground hover:bg-input"
        onClick={() => void dispatch(pinToShown(tellAgentOfCommands()))}
      >
        Tell the agent
      </button>
      <button
        type="button"
        className="flex-shrink-0 cursor-pointer rounded border border-solid border-border bg-transparent px-1.5 text-2xs text-foreground hover:bg-input"
        onClick={() =>
          setDismissed(
            new Set([...dismissed, ...shown.map((r) => r.toolCallId)]),
          )
        }
      >
        Dismiss
      </button>
    </div>
  );
}
