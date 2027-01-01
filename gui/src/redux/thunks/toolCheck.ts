import type { FromWebviewProtocol } from "core/protocol";
import type {
  ErrorWebviewMessage,
  WebviewSingleProtocolMessage,
} from "core/protocol/util";
import {
  formatToolCheckTiming,
  TOOL_CHECK_RECORD_AFTER_MS,
  type ToolCheckTiming,
} from "core/tools/checkTiming";

import type { IIdeMessenger } from "../../context/IdeMessenger";

/**
 * The steps between the end of the model's reply and the first tool
 * starting, as the activity line names them (util/streamActivity.ts).
 */
export type ToolCheckStep =
  /** tools/preprocessArgs; an edit tool reads its file here */
  | "arguments"
  | "edit-file"
  /** tools/evaluatePolicy: the rules, levels and safety checks */
  | "rules"
  /** tools/autoReview: the reviewer model (Automatic only) */
  | "reviewer"
  /** the audit record of a refused withheld call */
  | "audit";

/**
 * How long each step may wait for the extension. Each had no limit: a lost
 * reply, or a handler that never returned, left the turn on "Checking the
 * tool call" for as long as the window stayed open. A step whose bound
 * passes fails the way it fails today, never by running the call:
 *
 * - arguments (and edit-file): the call is not run, and the model is told
 *   the check did not answer (preprocessToolCalls).
 * - rules: an edit waits for the person, any other call is refused, both
 *   saying the rules were not checked (evaluateToolPolicies).
 * - reviewer: the call waits for the person, as when the reviewer fails.
 *   Core already gives the model 15 s (auto/review.ts); this covers the
 *   rest of the request.
 * - audit: the refusal it records stands; only the record is missing.
 */
export const TOOL_CHECK_BOUND_MS: Record<ToolCheckStep, number> = {
  arguments: 60_000,
  "edit-file": 60_000,
  rules: 60_000,
  reviewer: 60_000,
  audit: 10_000,
};

/**
 * The turn's other requests that had no limit.
 *
 * - compile (llm/compileChat) and call (tools/call): the request is never
 *   given up. When the bound passes the person is told what is waiting and
 *   chooses Keep waiting or Stop (thunks/turnWaits.ts). A tool has limits of
 *   its own, so the bound for one is long.
 * - cancel: what Stop asks of the extension. Stop goes on without the answer.
 */
export type OtherBound = "compile" | "call" | "cancel";

export const OTHER_BOUND_MS: Record<OtherBound, number> = {
  compile: 60_000,
  call: 10 * 60_000,
  cancel: 10_000,
};

export type BoundedStep = ToolCheckStep | OtherBound;

/** Read at call time: a test shortens a bound in its own table */
function boundMs(step: BoundedStep): number {
  return step in OTHER_BOUND_MS
    ? OTHER_BOUND_MS[step as OtherBound]
    : TOOL_CHECK_BOUND_MS[step as ToolCheckStep];
}

/** A reply that did not come within the bound */
export type TimedOutReply = ErrorWebviewMessage & { timedOut: true };

export function isTimedOut(reply: unknown): reply is TimedOutReply {
  return (
    !!reply &&
    typeof reply === "object" &&
    (reply as { timedOut?: unknown }).timedOut === true
  );
}

/** "60 s", "10 min" */
export function boundText(step: BoundedStep): string {
  const seconds = Math.round(boundMs(step) / 1000);
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

/**
 * A request for one step of the check, answered with a TimedOutReply when
 * the extension has not answered within the step's bound. A reply that
 * arrives later is dropped.
 */
export function requestWithin<T extends keyof FromWebviewProtocol>(
  messenger: IIdeMessenger,
  step: ToolCheckStep | "cancel",
  messageType: T,
  data: FromWebviewProtocol[T][0],
): Promise<WebviewSingleProtocolMessage<T> | TimedOutReply> {
  const ms = boundMs(step);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<TimedOutReply>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          status: "error",
          done: true,
          timedOut: true,
          error: `No answer to "${messageType}" within ${Math.round(ms / 1000)} s.`,
        }),
      ms,
    );
  });
  const reply = Promise.resolve(messenger.request(messageType, data)).finally(
    () => clearTimeout(timer),
  );
  return Promise.race([reply, late]);
}

/**
 * The clock of one check: which step is running (shown on the activity line)
 * and how long each took. `finish` records a check slower than
 * TOOL_CHECK_RECORD_AFTER_MS: one line in the webview's console and, through
 * the extension, in core's log, with the tool names and no argument values.
 */
export class ToolCheckClock {
  private readonly started: number;
  private current: { step: ToolCheckStep; at: number } | undefined;
  private readonly steps: { step: ToolCheckStep; ms: number }[] = [];
  private finished = false;
  /** A step was shown, so the end clears it (a turn without calls shows none) */
  private shown = false;

  constructor(
    private readonly show: (step: ToolCheckStep | undefined) => void,
    private readonly messenger: IIdeMessenger,
    private readonly now: () => number = Date.now,
  ) {
    this.started = now();
  }

  step(step: ToolCheckStep): void {
    if (this.finished || this.current?.step === step) return;
    this.close();
    this.current = { step, at: this.now() };
    this.shown = true;
    this.show(step);
  }

  private close() {
    if (!this.current) return;
    this.steps.push({
      step: this.current.step,
      ms: this.now() - this.current.at,
    });
    this.current = undefined;
  }

  /** The check ended (calls start, wait for the person, or the turn ended) */
  finish(outcome: string, tools: string[]): ToolCheckTiming | undefined {
    if (this.finished) return undefined;
    this.finished = true;
    this.close();
    if (this.shown) this.show(undefined);
    const timing: ToolCheckTiming = {
      totalMs: this.now() - this.started,
      steps: this.steps,
      tools,
      outcome,
    };
    if (timing.totalMs < TOOL_CHECK_RECORD_AFTER_MS) return undefined;
    console.warn(formatToolCheckTiming(timing));
    try {
      this.messenger.post("tools/checkTiming", timing);
    } catch {
      // the console line is the record
    }
    return timing;
  }
}
