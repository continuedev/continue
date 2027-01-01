import { ToolCallState } from "core";
import { useEffect, useState } from "react";
import {
  formatElapsed,
  formatToolCallSize,
  formatWait,
  SHOW_SECONDS_AFTER_MS,
  toolCallProgress,
} from "../../../util/streamActivity";

/**
 * Under a tool call whose arguments are still streaming: what is known so far
 * (the target once its value is whole, and how much has arrived). It is
 * rendered from the card's throttled state, so it changes a few times a
 * second at most, and it is not a live region.
 */
export function ToolCallStreamProgress({
  toolCallState,
}: {
  toolCallState: ToolCallState;
}) {
  const p = toolCallProgress(toolCallState);
  const size = formatToolCallSize(p);
  const what = p.target ? `${p.target}, ${size}` : size;
  const terminal =
    toolCallState.toolCall.function?.name === "run_terminal_command";
  const line = terminal
    ? p.complete
      ? `Command complete: ${what}`
      : p.chars === 0 && !p.target
        ? "Waiting for the command"
        : `Command so far: ${what}`
    : p.complete
      ? `Arguments complete: ${what}`
      : p.chars === 0 && !p.target
        ? "Waiting for the arguments"
        : `Arguments so far: ${what}`;
  return (
    <div
      className={`${terminal ? "break-words whitespace-pre-wrap" : "truncate"} px-4 text-xs text-description-muted`}
      data-testid="tool-call-progress"
      title={p.target}
    >
      {line}
    </div>
  );
}

/**
 * Beside a call that is running: how long it has run, from its `startedAt`,
 * ticking once a second (from 3 s on, so a quick call does not flash). A
 * wait for a command also says how long it may wait, from its argument.
 */
export function ToolCallRunningTime({
  toolCallState,
}: {
  toolCallState: ToolCallState;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const { startedAt } = toolCallState;
  if (startedAt === undefined) return null;
  const ran = now - startedAt;
  const wait = Number(toolCallState.parsedArgs?.waitSeconds);
  const waiting =
    toolCallState.toolCall.function?.name === "read_command_output" &&
    Number.isFinite(wait) &&
    wait > 0
      ? `waiting up to ${formatWait(wait)}`
      : "";
  const shown = [
    waiting,
    ran >= SHOW_SECONDS_AFTER_MS ? formatElapsed(ran) : "",
  ].filter(Boolean);
  if (!shown.length) return null;
  return (
    <span
      className="shrink-0 pt-1 text-2xs text-description-muted tabular-nums"
      data-testid="tool-call-running-time"
    >
      {shown.join(" · ")}
    </span>
  );
}
