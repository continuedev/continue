import type { ChatHistoryItem, PromptProgress } from "core/index.js";
import { formatNoData } from "core/llm/outputRate.js";
import { formatPromptProgress } from "core/llm/promptProgressText.js";
import { STALL_MS } from "core/llm/requestTiming.js";
import { maskCommandForDisplay } from "core/tools/permissions/displayMask.js";
import { isBoundaryReport } from "core/util/boundaryReports.js";

/**
 * The spinner row's text while the agent works: what the turn is doing right
 * now, from state the terminal UI already holds and a clock. Every number on
 * it is measured (a count of what arrived, or this machine's clock); a phase
 * with nothing measured says only its name. The wording and the phase names
 * follow the IDE's activity line so both agree.
 *
 * - Seconds show from 3 s on: a quick step would otherwise flash "0 s, 1 s".
 * - Silence becomes a hint after core's STALL_MS (15 s), the point where a
 *   request's timing record marks a stall, in core's words ("no data for
 *   15 s") with a likely reason. It is a hint, not an error: a
 *   provider that sends a tool call only when it is whole is silent for as
 *   long as the call takes.
 * - A wait for the person is not agent time: the whole-turn timer stops
 *   while a prompt is open, and the wait is shown on its own.
 */
export const SHOW_SECONDS_AFTER_MS = 3_000;
export const SILENCE_HINT_MS = STALL_MS;

/** The spinner text while a reply is held for tool call recovery. */
export const READING_REPLY_MESSAGE = "Checking the reply for a tool request...";

export type ActivityPhase =
  | "approval"
  | "running"
  | "reading"
  | "held"
  | "waiting"
  | "thinking"
  | "writing"
  | "tool-call"
  | "between";

/** The part of a model request the stream is in, and since when. */
export interface StepInfo {
  kind: "waiting" | "thinking" | "writing" | "tool-call" | "between";
  /** ms since the epoch: the step began (the clock of its own timer) */
  since: number;
  /** Characters that arrived in this step */
  chars: number;
  /** The last time a chunk of any kind arrived in this request */
  lastDataAt?: number;
  /** The tool call being written, once its name has arrived */
  callName?: string;
  /** The provider sends a tool call only when it is whole */
  toolCallsArriveWhole?: boolean;
}

export interface RunningTool {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  /** ms since the epoch: when the call began to run */
  startedAt?: number;
}

/** A wait for the person. */
export interface Approval {
  kind: "permission" | "question";
  toolName?: string;
  /** ms since the epoch: when the prompt appeared */
  since: number;
}

export interface ActivityInput {
  now: number;
  /** ms since the epoch: the turn began */
  turnStart: number;
  /** Time spent waiting for the person in earlier prompts of this turn */
  approvalMs?: number;
  approval?: Approval | null;
  running: RunningTool[];
  /**
   * A row below names the running tool, what it acts on and its time
   * (CurrentActionLine): this one says only that tools run, and how many
   */
  toolsNamedBelow?: boolean;
  /** Tool calls of the turn written and waiting to be checked or run */
  generated?: number;
  /** Finished tool calls of the model's last message in the turn */
  done?: number;
  step: StepInfo;
  recoveryHold?: boolean;
  promptProgress?: PromptProgress;
}

export interface ActivityDescription {
  phase: ActivityPhase;
  /** The phase in words: "Running read_file" */
  label: string;
  /** The file or the command's first word, masked */
  target?: string;
  /** "and 2 more" */
  more?: string;
  /** The step's own timer, "12 s", once it passes 3 s */
  stepTime?: string;
  /** The size that arrived, "1.2k characters" */
  size?: string;
  /** Silence: a short hint */
  hint?: string;
  /** The reply's live output rate, "about 42 tok/s"; never beside a hint */
  rate?: string;
  /** The whole turn so far, without the person's waits (ms) */
  turnMs: number;
}

/** "900", "1.2k", "34k", "1.2M": a count read at a glance. */
export function formatCount(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** "12 s", "2 min 5 s". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** Providers whose adapter hands over a native tool call only once it is whole. */
export function toolCallsArriveWhole(
  model: { provider?: string; model?: string } | null | undefined,
): boolean {
  const provider = model?.provider?.toLowerCase() ?? "";
  if (provider === "ollama" || provider === "gemini") return true;
  return provider === "vertexai" && /gemini/i.test(model?.model ?? "");
}

const PATH_KEYS = ["filepath", "filePath", "file_path", "path", "dirpath"];
const OTHER_KEYS = ["url", "query", "pattern"];

function shortenPath(path: string, max: number): string {
  if (path.length <= max) return path;
  return `…${path.slice(path.length - (max - 1))}`;
}

/**
 * What a tool call acts on, when that is cheap and safe to show: the file or
 * directory, or a command's first word (no arguments, which may hold a
 * secret). Masked as the approval card masks it. Undefined when there is none.
 */
export function toolTarget(
  args: Record<string, unknown> | undefined,
  max = 40,
): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const text = (key: string): string | undefined => {
    const v = args[key];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  for (const key of PATH_KEYS) {
    const v = text(key);
    if (v) return shortenPath(maskCommandForDisplay(v.split("\n")[0]), max);
  }
  const command = text("command");
  if (command) {
    const masked = maskCommandForDisplay(command.split("\n")[0]);
    // Skip leading VAR=value assignments: the first word is the program
    const word = masked
      .split(/\s+/)
      .find((w) => w && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    return word ? shortenPath(word, max) : undefined;
  }
  for (const key of OTHER_KEYS) {
    const v = text(key);
    if (v) {
      const line = maskCommandForDisplay(v.split("\n")[0]);
      return line.length > max ? `${line.slice(0, max - 1)}…` : line;
    }
  }
  return undefined;
}

/**
 * The items after the person's last message: the current turn. A background
 * job's report is a user-role item the turn itself adds, so it does not start
 * a new one.
 */
function currentTurn(history: ChatHistoryItem[]): ChatHistoryItem[] {
  let i = history.length - 1;
  while (
    i >= 0 &&
    (history[i].message.role !== "user" || isBoundaryReport(history[i].message))
  ) {
    i--;
  }
  return history.slice(i + 1);
}

export interface TurnTools {
  running: RunningTool[];
  generated: number;
  /**
   * Finished tool calls of the model's last message in the turn: none when
   * that message is a reply without tool calls, whatever ran before it
   */
  done: number;
}

const FINISHED = new Set(["done", "errored", "canceled"]);

/** The current turn's tool calls by state. */
export function turnTools(history: ChatHistoryItem[]): TurnTools {
  const running: RunningTool[] = [];
  let generated = 0;
  const turn = currentTurn(history);
  for (const item of turn) {
    for (const call of item.toolCallStates ?? []) {
      if (call.status === "calling") {
        running.push({
          id: call.toolCallId,
          name: call.toolCall?.function?.name || "a tool",
          args: call.parsedArgs ?? undefined,
          startedAt: call.startedAt,
        });
      } else if (call.status === "generated") generated++;
    }
  }
  const last = turn.findLast((item) => item.message.role === "assistant");
  const done = (last?.toolCallStates ?? []).filter((call) =>
    FINISHED.has(call.status),
  ).length;
  return { running, generated, done };
}

function seconds(ms: number): string | undefined {
  return ms >= SHOW_SECONDS_AFTER_MS ? formatElapsed(ms) : undefined;
}

function silenceHint(input: ActivityInput): string | undefined {
  const { step, now } = input;
  if (step.kind === "between") return undefined;
  const silent = now - (step.lastDataAt ?? step.since);
  if (silent < SILENCE_HINT_MS) return undefined;
  const quiet = formatNoData(silent);
  return step.toolCallsArriveWhole && step.kind !== "tool-call"
    ? `${quiet}, tool calls arrive whole`
    : `${quiet}, the server may be stalled`;
}

/** Which phase the turn is in, and the pieces of its line. */
export function describeActivity(input: ActivityInput): ActivityDescription {
  const { now, step, approval } = input;
  const waitingNow = approval ? Math.max(0, now - approval.since) : 0;
  const turnMs = Math.max(
    0,
    now - input.turnStart - (input.approvalMs ?? 0) - waitingNow,
  );

  if (approval) {
    // The row below names the tool when toolsNamedBelow is set
    const named = approval.toolName && !input.toolsNamedBelow;
    return {
      phase: "approval",
      label:
        approval.kind === "question"
          ? "Waiting for your answer"
          : named
            ? `Waiting for your approval: ${approval.toolName}`
            : "Waiting for your approval",
      turnMs,
      stepTime: seconds(waitingNow),
    };
  }

  if (input.running.length > 0 && input.toolsNamedBelow) {
    const n = input.running.length;
    return {
      phase: "running",
      label: n === 1 ? "Running a tool" : `Running ${n} tools`,
      turnMs,
    };
  }

  if (input.running.length > 0) {
    const since = (c: RunningTool) => c.startedAt ?? step.since;
    const oldest = input.running.reduce((a, b) =>
      since(b) < since(a) ? b : a,
    );
    const others = input.running.length - 1;
    return {
      phase: "running",
      label: `Running ${oldest.name}`,
      target: toolTarget(oldest.args),
      more: others > 0 ? `and ${others} more` : undefined,
      stepTime: seconds(now - since(oldest)),
      turnMs,
    };
  }

  if (input.promptProgress) {
    return {
      phase: "reading",
      label: formatPromptProgress(input.promptProgress),
      turnMs,
    };
  }
  if (input.recoveryHold) {
    return { phase: "held", label: READING_REPLY_MESSAGE, turnMs };
  }

  const inStep = seconds(now - step.since);
  const hint = silenceHint(input);
  const chars = step.chars > 0 ? `${formatCount(step.chars)} characters` : "";
  switch (step.kind) {
    case "thinking":
      return {
        phase: "thinking",
        label: "Thinking",
        size: chars || undefined,
        stepTime: inStep,
        hint,
        turnMs,
      };
    case "writing":
      return {
        phase: "writing",
        label: "Writing a reply",
        size: chars || undefined,
        stepTime: inStep,
        hint,
        turnMs,
      };
    case "tool-call":
      return {
        phase: "tool-call",
        label: step.callName
          ? `Writing a ${step.callName} call`
          : "Writing a tool call",
        size: chars || undefined,
        stepTime: inStep,
        hint,
        turnMs,
      };
    case "between": {
      const generated = input.generated ?? 0;
      const label =
        generated > 0
          ? `Checking the tool ${generated === 1 ? "call" : "calls"} before ${generated === 1 ? "it runs" : "they run"}`
          : (input.done ?? 0) > 0
            ? "Sending the tool results to the model"
            : "Finishing the reply";
      return { phase: "between", label, stepTime: inStep, turnMs };
    }
    default:
      return {
        phase: "waiting",
        label: "Waiting for the model",
        stepTime: inStep,
        hint,
        turnMs,
      };
  }
}

export interface FitOptions {
  /** Columns the text may use */
  width: number;
  /** A hint of the caller's, such as "ctrl+b to background" */
  extra?: string;
}

interface Choice {
  target: number; // longest target to show (0: none)
  /** The caller's hint: a key the person may need, so it goes last */
  extra: boolean;
  /** The output rate after the brackets */
  rate: boolean;
  turn: boolean;
  hint: boolean;
}

/** The line as one string of at most `width` columns. */
export function formatActivityLine(
  d: ActivityDescription,
  { width, extra }: FitOptions,
): string {
  const render = (c: Choice): string => {
    let main = d.label;
    const target =
      d.target && c.target > 0 ? shortenPath(d.target, c.target) : "";
    if (target) main += ` ${target}`;
    if (d.more) main += ` ${d.more}`;
    if (d.size) main += `, ${d.size}`;
    if (d.stepTime) main += `, ${d.stepTime}`;
    const tail: string[] = [];
    // The turn's number is left out where the line already says it
    if (c.turn && seconds(d.turnMs) && seconds(d.turnMs) !== d.stepTime) {
      tail.push(`turn ${formatElapsed(d.turnMs)}`);
    }
    if (c.hint && d.hint) tail.push(d.hint);
    tail.push("esc to interrupt");
    if (c.extra && extra) tail.push(extra);
    // Last on the row: it comes, goes and changes width
    const rate = c.rate && d.rate && !d.hint ? ` ${d.rate}` : "";
    return `${main} (${tail.join(" • ")})${rate}`;
  };
  const full = d.target ? d.target.length : 0;
  const choices: Choice[] = [
    { target: full, extra: true, rate: true, turn: true, hint: true },
    { target: 24, extra: true, rate: true, turn: true, hint: true },
    { target: 14, extra: true, rate: false, turn: true, hint: true },
    { target: 14, extra: true, rate: false, turn: false, hint: true },
    { target: 0, extra: true, rate: false, turn: false, hint: true },
    { target: 0, extra: true, rate: false, turn: false, hint: false },
    { target: 0, extra: false, rate: false, turn: false, hint: false },
  ];
  const max = Math.max(10, width);
  let last = "";
  for (const c of choices) {
    last = render(c);
    if ([...last].length <= max) return last;
  }
  const chars = [...last];
  return `${chars.slice(0, max - 1).join("")}…`;
}
