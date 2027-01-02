import { CommandLineIcon } from "@heroicons/react/24/outline";
import { memo, useContext, useEffect, useState } from "react";
import { IdeMessengerContext } from "../../../../context/IdeMessenger";
import { useLiveSessionIds } from "../../../../hooks/useRuntimeRouting";
import { useShowSession } from "../../../../hooks/useShowSession";
import { useAppDispatch, useAppSelector } from "../../../../redux/hooks";
import { withSession } from "../../../../redux/sessions/scope";
import { stopSession } from "../../../../redux/sessions/stopSession";
import {
  kindLabel,
  runningTaskCount,
  taskSummary,
  type BackgroundTask,
} from "../../../../util/backgroundTasks";
import { clock } from "../../../../util/commandRows";
import { refreshCommands } from "../../../../util/commandsStore";
import {
  isLoopWorkerLive,
  stopLoopWorker,
} from "../../../../util/subagents/loopWorkers";
import {
  isSubagentRunLive,
  stopSubagentRun,
} from "../../../../util/subagents/registry";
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
 * The running time of one task. It is the only part of a row that updates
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

function EndedTime({ task }: { task: BackgroundTask }) {
  const started = task.startedAt ?? 0;
  return (
    <span
      className="inline-block min-w-[3.25rem] flex-shrink-0 text-right tabular-nums"
      data-testid="command-time"
    >
      {clock((task.endedAt ?? started) - started)}
    </span>
  );
}

interface OutputState {
  lines: string[];
  moreLines: number;
  path?: string;
}

const ACTION =
  "cursor-pointer rounded border border-solid border-border bg-transparent px-1 text-2xs text-foreground hover:bg-input";

const Row = memo(function Row({
  task,
  showChat,
  openOutput,
  onToggleOutput,
  onStop,
  onOpen,
}: {
  task: BackgroundTask;
  showChat: boolean;
  openOutput?: OutputState;
  onToggleOutput: (task: BackgroundTask) => void;
  onStop: (task: BackgroundTask) => void;
  onOpen: (task: BackgroundTask) => void;
}) {
  const shortName =
    task.name.length > 60 ? `${task.name.slice(0, 60)}...` : task.name;
  const commandId = task.command?.id;
  return (
    <li
      className="flex min-w-0 flex-col gap-0.5"
      data-testid={
        commandId ? `command-row-${commandId}` : `task-row-${task.key}`
      }
      data-state={task.running ? "running" : "ended"}
      data-kind={task.kind}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs whitespace-nowrap">
        <span
          className="flex-shrink-0 rounded border border-solid border-border px-1 text-2xs"
          data-testid={`task-kind-${task.key}`}
        >
          {kindLabel(task.kind)}
        </span>
        <span
          className="max-w-[40%] min-w-0 flex-shrink truncate font-semibold"
          title={task.name}
        >
          {shortName}
        </span>
        <span
          className="flex-shrink-0 rounded border border-solid border-border px-1 text-2xs"
          data-testid={
            commandId ? `command-state-${commandId}` : `task-state-${task.key}`
          }
        >
          {task.state}
        </span>
        {showChat && task.kind !== "chat" && (
          <span
            className="max-w-[25%] min-w-0 truncate text-description-muted"
            title={task.chatTitle}
            data-testid={`task-chat-${task.key}`}
          >
            {task.chatTitle}
          </span>
        )}
        <span className="ml-auto flex flex-shrink-0 items-center gap-2 text-description-muted">
          {task.startedAt !== undefined &&
            (task.running ? (
              <RunningTime startedAt={task.startedAt} />
            ) : (
              <EndedTime task={task} />
            ))}
          {task.kind === "command" && commandId && (
            <button
              type="button"
              className={ACTION}
              onClick={() => onToggleOutput(task)}
              aria-expanded={!!openOutput}
              aria-label={`${openOutput ? "Hide" : "Show"} output of ${task.name}`}
            >
              {openOutput ? "Hide output" : "Show output"}
            </button>
          )}
          {task.canOpen && (
            <button
              type="button"
              className={ACTION}
              onClick={() => onOpen(task)}
              aria-label={`Open ${task.chatTitle}`}
            >
              Open
            </button>
          )}
          {task.canStop && (
            <button
              type="button"
              className={ACTION}
              onClick={() => onStop(task)}
              aria-label={`Stop ${task.name}`}
            >
              Stop
            </button>
          )}
        </span>
      </div>
      {task.lastLine && !openOutput && (
        <div
          className="truncate font-mono text-2xs text-description-muted"
          data-testid={
            commandId ? `command-last-${commandId}` : `task-last-${task.key}`
          }
        >
          {task.lastLine}
        </div>
      )}
      {openOutput && (
        <pre
          className="m-0 max-h-40 overflow-auto font-mono text-2xs whitespace-pre-wrap text-description-muted"
          data-testid={`command-output-${commandId}`}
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

function Panel({ tasks }: { tasks: readonly BackgroundTask[] }) {
  const ideMessenger = useContext(IdeMessengerContext);
  const dispatch = useAppDispatch();
  const showSession = useShowSession();
  const liveIds = useLiveSessionIds();
  const [outputs, setOutputs] = useState<Record<string, OutputState>>({});
  const openIds = Object.keys(outputs).join(",");
  const sessionId = useAppSelector((s) => s.session.id);
  const showChat = liveIds.length > 1;

  // While the list is open, the last lines are asked for every two seconds
  useEffect(() => {
    const load = async () => {
      await refreshCommands(ideMessenger, sessionId, liveIds);
      for (const key of openIds ? openIds.split(",") : []) {
        const cut = key.indexOf(":");
        const owner = cut >= 0 ? key.slice(0, cut) : "";
        const id = cut >= 0 ? key.slice(cut + 1) : "";
        if (!owner || !id) continue;
        const result = await ideMessenger.request("commands/output", {
          sessionId: owner,
          id,
        });
        if (result.status === "success" && result.content) {
          setOutputs((o) => (key in o ? { ...o, [key]: result.content! } : o));
        }
      }
    };
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [ideMessenger, openIds, sessionId, liveIds]);

  const outputKey = (task: BackgroundTask) =>
    `${task.sessionId}:${task.command?.id ?? ""}`;

  const toggle = async (task: BackgroundTask) => {
    const id = task.command?.id;
    if (!id) return;
    const key = outputKey(task);
    if (key in outputs) {
      setOutputs(({ [key]: _gone, ...rest }) => rest);
      return;
    }
    setOutputs((o) => ({ ...o, [key]: { lines: [], moreLines: 0 } }));
    const result = await ideMessenger.request("commands/output", {
      sessionId: task.sessionId,
      id,
    });
    if (result.status === "success" && result.content) {
      setOutputs((o) => (key in o ? { ...o, [key]: result.content! } : o));
    }
  };
  const stop = async (task: BackgroundTask) => {
    if (task.kind === "command" && task.command) {
      await ideMessenger.request("commands/stop", {
        sessionId: task.sessionId,
        id: task.command.id,
      });
      await refreshCommands(ideMessenger, sessionId, liveIds);
      return;
    }
    if (task.kind === "subagent" && task.toolCallId) {
      if (isSubagentRunLive(task.toolCallId)) stopSubagentRun(task.toolCallId);
      return;
    }
    if (task.kind === "loop-worker" && task.itemId) {
      if (isLoopWorkerLive(task.itemId, task.sessionId)) {
        stopLoopWorker(task.itemId, task.sessionId);
      }
      return;
    }
    if (task.kind === "chat") {
      await dispatch(withSession(task.sessionId, stopSession()));
    }
  };
  const open = (task: BackgroundTask) => {
    if (task.sessionId === sessionId) {
      const target = task.toolCallId
        ? `subagent-card-${task.toolCallId}`
        : task.itemId
          ? `loop-worker-${task.itemId}`
          : undefined;
      if (target) {
        const el = document.querySelector<HTMLElement>(
          `[data-testid=${JSON.stringify(target)}]`,
        );
        if (el) {
          el.scrollIntoView?.({ block: "center", behavior: "smooth" });
          return;
        }
      }
    }
    void showSession(task.sessionId);
  };
  return (
    <div
      className="w-[min(36rem,90vw)] p-2"
      role="region"
      aria-label="Background tasks"
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {tasks.map((task) => (
          <Row
            key={task.key}
            task={task}
            showChat={showChat}
            openOutput={task.command ? outputs[outputKey(task)] : undefined}
            onToggleOutput={(t) => void toggle(t)}
            onStop={(t) => void stop(t)}
            onOpen={open}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * Beside the other status controls of the chat toolbar: every background
 * task of this window. It is mounted while anything is running or ended
 * lately, shows how many run, and opens a list with the kind, the chat that
 * owns it, the state, Open and Stop.
 */
export function RunningCommandsButton({
  tasks,
}: {
  tasks: readonly BackgroundTask[];
}) {
  const running = runningTaskCount(tasks);
  const summary = taskSummary(tasks);
  return (
    <Popover className="relative">
      <ToolTip delayShow={700} content={summary}>
        <PopoverButton
          aria-label={`${summary}. Show background tasks`}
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
        <Panel tasks={tasks} />
      </PopoverPanel>
    </Popover>
  );
}
