import { CommandLineIcon } from "@heroicons/react/24/outline";
import type { CommandSummary } from "core/util/commandSummary";
import { memo, useContext, useEffect, useState } from "react";
import { IdeMessengerContext } from "../../../../context/IdeMessenger";
import { useAppSelector } from "../../../../redux/hooks";
import { clock, runningCount, stateLabel } from "../../../../util/commandRows";
import { refreshCommands } from "../../../../util/commandsStore";
import { Popover, PopoverButton, PopoverPanel } from "../../../ui";
import { ToolTip } from "../../../gui/Tooltip";

/** One shared one-second clock for the running times. */
const tickers = new Set<(now: number) => void>();
let tickTimer: ReturnType<typeof setInterval> | undefined;
function useSecond(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    tickers.add(setNow);
    tickTimer ??= setInterval(() => {
      const t = Date.now();
      tickers.forEach((f) => f(t));
    }, 1000);
    return () => {
      tickers.delete(setNow);
      if (tickers.size === 0 && tickTimer !== undefined) {
        clearInterval(tickTimer);
        tickTimer = undefined;
      }
    };
  }, []);
  return now;
}

/**
 * The running time of one command. It is the only part of a row that updates
 * every second, and it has a fixed width, so neither its siblings nor the
 * row's wrapping change as the numbers do.
 */
function RunningTime({ startedAt }: { startedAt: number }) {
  const now = useSecond();
  return (
    <span
      className="inline-block min-w-[3.25rem] flex-shrink-0 text-right tabular-nums"
      data-testid="command-time"
    >
      {clock(now - startedAt)}
    </span>
  );
}

function EndedTime({ row }: { row: CommandSummary }) {
  return (
    <span
      className="inline-block min-w-[3.25rem] flex-shrink-0 text-right tabular-nums"
      data-testid="command-time"
    >
      {clock((row.endedAt ?? row.startedAt) - row.startedAt)}
    </span>
  );
}

interface OutputState {
  lines: string[];
  moreLines: number;
  path?: string;
}

const Row = memo(function Row({
  row,
  openOutput,
  onToggleOutput,
  onStop,
}: {
  row: CommandSummary;
  openOutput?: OutputState;
  onToggleOutput: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const label = stateLabel(row);
  const shortCommand =
    row.command.length > 60 ? `${row.command.slice(0, 60)}...` : row.command;
  return (
    <li
      className="flex min-w-0 flex-col gap-0.5"
      data-testid={`command-row-${row.id}`}
      data-state={row.state}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs whitespace-nowrap">
        <span
          className="max-w-[50%] min-w-0 flex-shrink truncate font-semibold"
          title={row.command}
        >
          {shortCommand}
        </span>
        <span
          className="flex-shrink-0 rounded border border-solid border-border px-1 text-2xs"
          data-testid={`command-state-${row.id}`}
        >
          {label}
        </span>
        <span className="ml-auto flex flex-shrink-0 items-center gap-2 text-description-muted">
          {row.state === "running" ? (
            <RunningTime startedAt={row.startedAt} />
          ) : (
            <EndedTime row={row} />
          )}
          <button
            type="button"
            className="cursor-pointer rounded border border-solid border-border bg-transparent px-1 text-2xs text-foreground hover:bg-input"
            onClick={() => onToggleOutput(row.id)}
            aria-expanded={!!openOutput}
            aria-label={`${openOutput ? "Hide" : "Show"} output of ${row.command}`}
          >
            {openOutput ? "Hide output" : "Show output"}
          </button>
          {row.state === "running" && (
            <button
              type="button"
              className="cursor-pointer rounded border border-solid border-border bg-transparent px-1 text-2xs text-foreground hover:bg-input"
              onClick={() => onStop(row.id)}
              aria-label={`Stop ${row.command}`}
            >
              Stop
            </button>
          )}
        </span>
      </div>
      {row.lastLine && !openOutput && (
        <div
          className="truncate font-mono text-2xs text-description-muted"
          data-testid={`command-last-${row.id}`}
        >
          {row.lastLine}
        </div>
      )}
      {openOutput && (
        <pre
          className="m-0 max-h-40 overflow-auto font-mono text-2xs whitespace-pre-wrap text-description-muted"
          data-testid={`command-output-${row.id}`}
        >
          {openOutput.moreLines > 0
            ? `[${openOutput.moreLines.toLocaleString("en-US")} earlier lines not shown${openOutput.path ? `: full output in ${openOutput.path}` : ""}]\n`
            : ""}
          {openOutput.lines.join("\n") || "(no output yet)"}
        </pre>
      )}
    </li>
  );
});

function Panel({ rows }: { rows: readonly CommandSummary[] }) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [outputs, setOutputs] = useState<Record<string, OutputState>>({});
  const openIds = Object.keys(outputs).join(",");
  const sessionId = useAppSelector((s) => s.session.id);

  // While the list is open, the last lines are asked for every two seconds
  useEffect(() => {
    const load = async () => {
      await refreshCommands(ideMessenger, sessionId);
      for (const id of openIds ? openIds.split(",") : []) {
        const result = await ideMessenger.request("commands/output", {
          sessionId,
          id,
        });
        if (result.status === "success" && result.content) {
          setOutputs((o) => (id in o ? { ...o, [id]: result.content! } : o));
        }
      }
    };
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [ideMessenger, openIds, sessionId]);

  const toggle = async (id: string) => {
    if (id in outputs) {
      setOutputs(({ [id]: _gone, ...rest }) => rest);
      return;
    }
    setOutputs((o) => ({ ...o, [id]: { lines: [], moreLines: 0 } }));
    const result = await ideMessenger.request("commands/output", {
      sessionId,
      id,
    });
    if (result.status === "success" && result.content) {
      setOutputs((o) => (id in o ? { ...o, [id]: result.content! } : o));
    }
  };
  const stop = async (id: string) => {
    await ideMessenger.request("commands/stop", { sessionId, id });
    await refreshCommands(ideMessenger, sessionId);
  };
  return (
    <div
      className="w-[min(32rem,90vw)] p-2"
      role="region"
      aria-label="Running commands"
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            openOutput={outputs[row.id]}
            onToggleOutput={(id) => void toggle(id)}
            onStop={(id) => void stop(id)}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * Beside the other status controls of the chat toolbar: the commands the
 * agent started in the background. It is mounted only while this session has
 * a running command or one that ended lately (so the toolbar does not move
 * when there are none), shows how many run, and opens a list with each
 * command's running time, state and last line, a Stop and Show output.
 */
export function RunningCommandsButton({
  rows,
}: {
  rows: readonly CommandSummary[];
}) {
  const running = runningCount(rows);
  const summary =
    running > 0
      ? `${running} running command${running === 1 ? "" : "s"}`
      : `${rows.length} command${rows.length === 1 ? "" : "s"} ended`;
  return (
    <Popover className="relative">
      <ToolTip delayShow={700} content={summary}>
        <PopoverButton
          aria-label={`${summary}. Show commands`}
          data-testid="block-settings-toolbar-running-commands"
          className="relative m-0 flex cursor-pointer items-center gap-0.5 rounded-full border-none bg-transparent px-1.5 py-1 select-none"
        >
          <CommandLineIcon
            className={`h-[13px] w-[13px] shrink-0 ${running > 0 ? "text-foreground" : "text-description-muted"}`}
            aria-hidden="true"
          />
          {running > 0 && (
            <span
              className="text-2xs tabular-nums"
              data-testid="block-settings-toolbar-running-commands-count"
              aria-hidden="true"
            >
              {running}
            </span>
          )}
        </PopoverButton>
      </ToolTip>
      <PopoverPanel
        anchor="bottom start"
        className="z-[200000] rounded-sm border border-solid border-border bg-vsc-input-background shadow-md"
      >
        <Panel rows={rows} />
      </PopoverPanel>
    </Popover>
  );
}
