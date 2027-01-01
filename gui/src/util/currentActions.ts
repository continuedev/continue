import type { ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { maskArgsForDisplay } from "core/tools/permissions/displayMask";
import { revealHidden } from "core/util/hiddenCharacters";
import type { RootState } from "../redux/store";
import type { ToolCheckStep } from "../redux/thunks/toolCheck";
import {
  currentTurn,
  formatElapsed,
  formatToolCallSize,
  formatWait,
  SHOW_SECONDS_AFTER_MS,
  toolCallProgress,
} from "./streamActivity";
import {
  exitCodeOf,
  terminalStatusType,
} from "../components/UnifiedTerminal/terminalStatus";
import { readArgumentArrival } from "./toolCallArguments";
import {
  ACTION_TEXT,
  actionKind,
  actionLabel,
  type ActionKind,
  type ActionState,
  shortenObject,
  shortPath,
  urlHost,
} from "core/tools/actionText";

/** The actions line above the input: core/tools/actionText.ts has its wording. */

/** An entry stays this long after its action ends, then leaves the line. */
export const ACTION_LINGER_MS = 2_500;
/** Entries shown in full; the rest are a count. */
export const MAX_ACTIONS_SHOWN = 2;

export interface ActionEntry {
  id: string;
  kind: ActionKind;
  /** A heroicon's name (24/outline) */
  icon: string;
  state: ActionState;
  /** The whole line: kind, object and state */
  text: string;
}

/**
 * What the action acts on, from the one or two arguments that matter for its
 * kind. A value that is still being written is not shown: a path or a command
 * cut anywhere reads as another path or command.
 */
function objectOf(
  kind: ActionKind,
  call: Pick<ToolCallState, "toolCall" | "parsedArgs" | "tool">,
  fallback: string | undefined,
): string[] {
  const name = call.toolCall.function?.name ?? "";
  const raw = call.toolCall.function?.arguments ?? "";
  const { arrivingKey } = readArgumentArrival(raw);
  const args: Record<string, unknown> =
    call.parsedArgs && typeof call.parsedArgs === "object"
      ? call.parsedArgs
      : {};
  const str = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = args[key];
      if (key !== arrivingKey && typeof value === "string" && value.trim()) {
        return maskArgsForDisplay(value);
      }
    }
    return undefined;
  };
  const path = () => {
    const p = str("filepath", "filePath", "file_path", "path");
    return p ? shortPath(p) : undefined;
  };
  const one = (value: string | undefined) => (value ? [value] : []);

  switch (kind) {
    case "terminal":
      if (name === "read_command_output") return [ACTION_TEXT.commandOutput];
      if (name === "stop_command") return [ACTION_TEXT.stopCommand];
      return one(fallback);
    case "edit":
    case "create":
      return one(path());
    case "read": {
      if (name === BuiltInToolNames.ReadCurrentlyOpenFile) {
        return [ACTION_TEXT.openFile];
      }
      const p = path();
      if (!p) return [];
      const ranged =
        (args.startLine !== undefined && arrivingKey !== "startLine") ||
        (args.endLine !== undefined && arrivingKey !== "endLine");
      return ranged
        ? [p, ACTION_TEXT.lines(args.startLine, args.endLine)]
        : [p];
    }
    case "search": {
      const q = str("query", "pattern", "symbol", "symbolName");
      return one(q ? shortenObject(q) : fallback);
    }
    case "list": {
      const dir = str("dirPath", "dirpath", "path");
      if (dir) return [shortPath(dir)];
      // No folder named means the workspace's, once the arguments are whole
      return readArgumentArrival(raw).complete
        ? [ACTION_TEXT.workspaceFolder]
        : [];
    }
    case "web": {
      const url = str("url");
      if (url) return [urlHost(url)];
      const q = str("query");
      return one(q && shortenObject(q));
    }
    case "mcp": {
      const tool = call.tool?.originalFunctionName ?? name;
      return fallback ? [tool, fallback] : [tool];
    }
    case "subagent": {
      const what = str("description", "agent", "subagent_type");
      return one(what && shortenObject(what));
    }
    case "plan": {
      const title = str("title");
      return one(title && shortenObject(title));
    }
    default:
      return one(fallback);
  }
}

export interface ActionContext {
  now: number;
  /** A request is under way: a written call is being checked, not waiting */
  streaming: boolean;
  /** The step of the check that runs (thunks/toolCheck.ts) */
  checkStep?: ToolCheckStep;
}

function elapsedText(ms: number): string {
  return ms >= SHOW_SECONDS_AFTER_MS ? formatElapsed(ms) : "";
}

/** The status line a command's result carries, which its card draws. */
function commandStatus(call: ToolCallState): string | undefined {
  return actionKind(call) === "terminal"
    ? call.output?.find((item) => item.status)?.status
    : undefined;
}

/** The state of a call on the line, or none when it has left the line. */
export function actionState(
  call: ToolCallState,
  ctx: ActionContext,
): ActionState | undefined {
  switch (call.status) {
    case "generating":
      return "arriving";
    case "generated":
      return ctx.streaming ? "checking" : "waiting";
    case "calling":
      return "running";
    default: {
      const { endedAt } = call;
      if (endedAt === undefined || ctx.now - endedAt >= ACTION_LINGER_MS) {
        return undefined;
      }
      if (call.decision?.outcome === "blocked") return "refused";
      if (call.status === "canceled") return "cancelled";
      const status = commandStatus(call);
      if (exitCodeOf(status) !== undefined) return "exited";
      if (terminalStatusType(status, "completed") === "failed") return "failed";
      return call.status === "done" ? "done" : "failed";
    }
  }
}

/** One entry of the line; undefined for a call that is not on it. */
export function actionEntry(
  call: ToolCallState,
  ctx: ActionContext,
): ActionEntry | undefined {
  const state = actionState(call, ctx);
  if (!state) return undefined;
  const kind = actionKind(call);
  const words = ACTION_TEXT.kind[kind];
  const label = actionLabel(call, kind);
  const progress = toolCallProgress(call);
  const object = objectOf(
    kind,
    call,
    progress.target && shortenObject(progress.target),
  );

  let last: string;
  switch (state) {
    case "arriving": {
      const size = formatToolCallSize(progress);
      last = progress.complete
        ? ACTION_TEXT.received(size)
        : progress.chars > 0
          ? ACTION_TEXT.arriving(size)
          : "";
      break;
    }
    case "checking":
      last = ctx.checkStep
        ? ACTION_TEXT.check[ctx.checkStep]
        : ACTION_TEXT.checking;
      break;
    case "waiting":
      last = ACTION_TEXT.waiting;
      break;
    case "running": {
      const elapsed =
        call.startedAt === undefined
          ? ""
          : elapsedText(ctx.now - call.startedAt);
      const wait = Number(call.parsedArgs?.waitSeconds);
      last =
        call.toolCall.function?.name === "read_command_output" &&
        Number.isFinite(wait) &&
        wait > 0
          ? ACTION_TEXT.waitingUpTo(formatWait(wait), elapsed)
          : ACTION_TEXT.running(elapsed);
      break;
    }
    case "exited":
      last = ACTION_TEXT.exited(exitCodeOf(commandStatus(call))!);
      break;
    default:
      last = ACTION_TEXT[state];
  }

  const parts = [
    label,
    // While nothing of the object is readable, say what is being written
    ...(object.length === 0 && state === "arriving"
      ? [words.composing]
      : object),
    last,
  ].filter(Boolean);
  return {
    id: call.toolCallId,
    kind,
    icon: call.tool?.toolCallIcon ?? words.icon,
    state,
    text: revealHidden(parts.join(ACTION_TEXT.separator)).text,
  };
}

const ENDED: ActionState[] = [
  "done",
  "exited",
  "failed",
  "refused",
  "cancelled",
];

export interface CurrentActions {
  /** A turn is under way: the row keeps its place even with no entry */
  active: boolean;
  /** Actions in progress first, then the ones that just ended */
  entries: ActionEntry[];
}

function turnIsActive(state: RootState): boolean {
  if (state.session.isStreaming) return true;
  return currentTurn(state.session.history).some((item) =>
    item.toolCallStates?.some(
      (c) => c.status === "generated" || c.status === "calling",
    ),
  );
}

export function selectCurrentActions(
  state: RootState,
  now: number,
): CurrentActions {
  const active = turnIsActive(state);
  if (!active) return { active, entries: [] };
  const ctx: ActionContext = {
    now,
    streaming: state.session.isStreaming,
    checkStep: state.session.streamActivity?.checkStep?.step,
  };
  const entries: ActionEntry[] = [];
  for (const item of currentTurn(state.session.history)) {
    for (const call of item.toolCallStates ?? []) {
      const e = actionEntry(call, ctx);
      if (e) entries.push(e);
    }
  }
  const ended = (e: ActionEntry) => (ENDED.includes(e.state) ? 1 : 0);
  entries.sort((a, b) => ended(a) - ended(b));
  return { active, entries };
}

/**
 * Changes when the row must be drawn at once: the turn starts or ends, or a
 * call joins the line or changes state. Cheap: it reads no argument text.
 */
export function currentActionsKey(state: RootState): string {
  if (!turnIsActive(state)) return "";
  const calls = currentTurn(state.session.history).flatMap((item) =>
    (item.toolCallStates ?? []).map((c) => `${c.toolCallId}:${c.status}`),
  );
  return `${state.session.isStreaming ? "s" : "w"}|${state.session.streamActivity?.checkStep?.step ?? ""}|${calls.join(",")}`;
}

/** A call of the current session by id, for the arguments opened from the line. */
export function selectToolCallById(
  state: RootState,
  toolCallId: string,
): ToolCallState | undefined {
  const history = state.session.history;
  for (let i = history.length - 1; i >= 0; i--) {
    const found = history[i].toolCallStates?.find(
      (c) => c.toolCallId === toolCallId,
    );
    if (found) return found;
  }
  return undefined;
}
