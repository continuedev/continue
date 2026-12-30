import type { LoopState, ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import type { AttentionAction, AttentionEvent } from "core/util/attention";

/** A turn that took less than this ends without a notification (as GAP9 in the CLI). */
export const LONG_TURN_MS = 30_000;

const EDIT_TOOLS = new Set<string>([
  BuiltInToolNames.EditExistingFile,
  BuiltInToolNames.SingleFindAndReplace,
  BuiltInToolNames.MultiEdit,
  BuiltInToolNames.CreateNewFile,
]);

export function actionOf(toolName: string): AttentionAction {
  if (toolName === BuiltInToolNames.RunTerminalCommand) return "command";
  return EDIT_TOOLS.has(toolName) ? "edit" : "tool";
}

export interface WaitingInput {
  sessionId: string;
  /** While a reply streams, a generated call is being checked, not waiting. */
  isStreaming: boolean;
  pending: readonly ToolCallState[];
  /** A plan's undecided questions, outside a loop. */
  planCallId?: string;
  /** Another plan of a session that is not on screen: nobody sees its card. */
  hiddenPlanCallId?: string;
  /** The session's title, when it is not the one on screen. */
  title?: string;
  loop?: LoopState;
}

/** An Unattended loop decides by itself, so its waits do not notify. */
function isAttended(loop: LoopState | undefined): boolean {
  const autonomy = loop?.autonomy ?? "auto";
  return autonomy === "supervised" || autonomy === "auto";
}

/** A Supervised or Auto loop that stopped to wait for the person (UJ26). */
function loopWait(loop: LoopState | undefined): string | undefined {
  if (!isAttended(loop)) return undefined;
  if (loop?.status !== "waiting" && loop?.status !== "awaiting_plan") {
    return undefined;
  }
  return `${loop.status}:${loop.waitingSince ?? ""}`;
}

/**
 * The first question a loop has open, also while it goes on with other items.
 * One at a time: the chat shows them all when it is opened.
 */
function loopQuestion(loop: LoopState | undefined): string | undefined {
  if (!loop || loop.status === "stopped" || !isAttended(loop)) return undefined;
  return loop.questions?.find((q) => !q.answerId && !q.decidedAlone)?.id;
}

/** Everything waiting on the person right now, one event per item. */
export function waitingItems(input: WaitingInput): AttentionEvent[] {
  const { sessionId } = input;
  const waiting = (
    kind: AttentionEvent["kind"],
    id: string,
    action?: AttentionAction,
  ): AttentionEvent => ({
    kind,
    state: "waiting",
    sessionId,
    id,
    ...(action ? { action } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
  });

  const approvals = input.isStreaming
    ? []
    : input.pending
        // A call a countdown will decide is not waiting for anyone
        .filter((c) => !c.askTimer || c.askTimer.kept)
        .map((c) =>
          waiting("approval", c.toolCallId, actionOf(c.toolCall.function.name)),
        );
  // Of a chat that is not on screen nobody sees the question. It stands for the
  // loop's wait too, so a loop that stops for it later does not notify again
  const questionId =
    input.title !== undefined ? loopQuestion(input.loop) : undefined;
  const loopId = questionId ? undefined : loopWait(input.loop);
  return [
    ...approvals,
    ...(input.planCallId ? [waiting("question", input.planCallId)] : []),
    ...(input.hiddenPlanCallId
      ? [waiting("plan", input.hiddenPlanCallId)]
      : []),
    ...(questionId ? [waiting("question", questionId)] : []),
    ...(loopId ? [waiting("loop-waiting", loopId)] : []),
  ];
}

/** The loop ended by itself; the person's own Stop or mode switch does not count. */
export function loopStoppedByItself(
  before: LoopState["status"] | undefined,
  loop: LoopState | undefined,
): boolean {
  return (
    !!before &&
    before !== "stopped" &&
    loop?.status === "stopped" &&
    loop.stopReason !== "stopped" &&
    loop.stopReason !== "left_loop"
  );
}
