import type { LoopQuestion, LoopState } from "core/index.js";
import {
  LOOP_AUTONOMY,
  LOOP_STRATEGIES,
  loopStrategy,
} from "core/util/loopMode.js";

import { getSessionTaskPlan } from "../../session.js";

import {
  loopControlActions,
  loopControlLabel,
  type LoopControlAction,
} from "./loopControls.js";
import {
  waitingActionLabel,
  waitingActions,
  type WaitingAction,
} from "./loopWaiting.js";

/** The rows of the loop's inbox (`/loop`) and what each says. */

export type InboxAction =
  | { kind: "answer"; question: LoopQuestion }
  | { kind: "choose"; question: LoopQuestion; option: string }
  | { kind: "confirm"; question: LoopQuestion }
  | { kind: "approve"; question: LoopQuestion; approve: boolean }
  | { kind: "note" }
  | { kind: "continue" }
  | { kind: "resume" }
  | WaitingAction
  | { kind: "level" }
  | { kind: "strategy" }
  | { kind: "parallel" }
  | { kind: "stop" }
  | { kind: "control"; control: LoopControlAction }
  | { kind: "close" };

export function actionLabel(action: InboxAction, loop: LoopState): string {
  switch (action.kind) {
    case "choose":
      return `Choose "${action.option}" (${action.question.id})`;
    case "answer":
      return action.question.options?.length
        ? `Other: answer ${action.question.id} in your own words`
        : `Answer ${action.question.id}`;
    case "confirm":
      return `Keep the default (${action.question.id})`;
    case "approve":
      return action.approve
        ? `Allow once (${action.question.id})`
        : `Don't allow (${action.question.id})`;
    case "note":
      return "Write a note about the plan";
    case "continue":
      return "Continue the loop with the new plan";
    case "resume":
      return "Resume the loop";
    case "defaults":
    case "reject":
    case "raise":
    case "rounds":
      return waitingActionLabel(action);
    case "level":
      return `Level: ${LOOP_AUTONOMY[loop.autonomy ?? "auto"].label} (Enter to change)`;
    case "strategy":
      return `Strategy: ${LOOP_STRATEGIES[loopStrategy(loop)].label} (Enter to change)`;
    case "parallel":
      return `Parallel waves: ${loop.parallelOn ? "on" : "off"} (Enter to change)`;
    case "stop":
      return "Stop after this item";
    case "control":
      return loopControlLabel(action.control, loop, getSessionTaskPlan());
    case "close":
      return "Close";
  }
}

export function inboxActions(loop: LoopState): InboxAction[] {
  const actions: InboxAction[] = [];
  const waiting = waitingActions(loop);
  actions.push(...waiting.first);
  for (const question of loop.questions.filter((q) => !q.answerId)) {
    if (question.kind === "approval") {
      // A call too long to show in full cannot be allowed from here
      if (!question.approval?.detailCut) {
        actions.push({ kind: "approve", question, approve: true });
      }
      actions.push({ kind: "approve", question, approve: false });
    } else if (question.kind === "assumption") {
      actions.push({ kind: "confirm", question });
    }
    // The choices the agent offered come first, then "Other"
    if (question.kind !== "approval") {
      for (const option of question.options ?? []) {
        actions.push({ kind: "choose", question, option });
      }
    }
    actions.push({ kind: "answer", question });
  }
  actions.push({ kind: "note" });
  if (loop.status === "awaiting_plan") actions.push({ kind: "continue" });
  actions.push(...waiting.afterContinue);
  actions.push({ kind: "level" });
  actions.push({ kind: "strategy" });
  actions.push({ kind: "parallel" });
  const controls = loopControlActions(loop, getSessionTaskPlan()).map(
    (control) => ({ kind: "control" as const, control }),
  );
  const stopNow = controls.filter((c) => c.control.kind === "stopNow");
  actions.push(...controls.filter((c) => c.control.kind !== "stopNow"));
  if (loop.status !== "stopped" && !loop.stopRequested) {
    actions.push({ kind: "stop" });
  }
  actions.push(...stopNow);
  actions.push({ kind: "close" });
  return actions;
}
