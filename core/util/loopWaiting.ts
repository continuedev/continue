import type {
  ChatHistoryItem,
  LoopPreviousPlan,
  LoopQuestion,
  LoopState,
  LoopStopReason,
} from "../index.js";
import { DEFAULT_YOU_DECIDE } from "../tools/permissions/policy.js";
import { autoAnswerFor } from "./autoAnswer.js";
import {
  answerLoop,
  isLoopPaused,
  LOOP_AUTONOMY,
  LOOP_BUDGET_BOUNDS,
  LOOP_LIMITS,
  type LoopContext,
  type LoopControlResult,
  nextRunnableItem,
  resumeLoop,
  setLoopBudget,
  stopLoop,
} from "./loopMode.js";
import { releasedReminders } from "./loopReminders.js";

/**
 * The states in which a loop waits for the person, and what each of them
 * offers: what it waits for and since when, the defaults the loop can go on
 * with, a rejection of a re-plan, and a higher rounds limit. One source for
 * the panel, the terminal and `cn serve`.
 */

export interface LoopDefault {
  questionId: string;
  itemId: string;
  question: string;
  /** The answer that is given */
  text: string;
  /** Where it comes from, so the person is told */
  basis: "recommended" | "assumption" | "first";
}

const BASIS_WORDS: Record<LoopDefault["basis"], string> = {
  recommended: "the option marked recommended",
  assumption: "the agent's stated assumption",
  first: "the agent's first option",
};

/**
 * The default of one question, or undefined when none is safe: an approval is
 * never given for the person, a budget limit has no default, a question of a
 * type the person decides themselves (the Questions policy's list) is theirs,
 * and a question that offered nothing has nothing to show.
 */
export function loopDefaultFor(
  loop: LoopState,
  question: LoopQuestion,
): Pick<LoopDefault, "text" | "basis"> | undefined {
  if (question.kind === "approval" || question.overBudget) return undefined;
  // "access" is not in the policy's list: it is always the person's
  const yours: readonly string[] = [
    "access",
    ...(loop.policy?.youDecide ?? DEFAULT_YOU_DECIDE),
  ];
  if (question.type && yours.includes(question.type)) return undefined;
  const answer = autoAnswerFor(question.options, question.assumption);
  if (answer.basis === "none") return undefined;
  const basis =
    answer.basis === "first"
      ? "first"
      : question.assumption && answer.text === question.assumption.trim()
        ? "assumption"
        : "recommended";
  return { text: answer.text.slice(0, LOOP_LIMITS.maxAnswerLength), basis };
}

const holdsItem = (q: LoopQuestion) =>
  !q.answerId && (q.kind === "blocking" || q.kind === "approval");

/**
 * What "Go on with defaults" would answer: the questions of every waiting item
 * that all have a default. An item with one question that has none keeps
 * waiting, so nothing of it is answered.
 */
export function loopDefaults(loop: LoopState): LoopDefault[] {
  if (loop.status !== "waiting") return [];
  return loop.items
    .filter((item) => item.status === "waiting")
    .flatMap((item) => {
      const open = loop.questions.filter(
        (q) => q.itemId === item.id && holdsItem(q),
      );
      const found = open.flatMap((q) => {
        const fallback = loopDefaultFor(loop, q);
        return fallback
          ? [
              {
                questionId: q.id,
                itemId: item.id,
                question: q.question,
                ...fallback,
              },
            ]
          : [];
      });
      return found.length === open.length ? found : [];
    });
}

/** One line that says exactly what a default is. */
export function describeLoopDefault(d: LoopDefault): string {
  return `${d.questionId} (item ${d.itemId}): "${d.text}" (${BASIS_WORDS[d.basis]})`;
}

/** Answers every question of loopDefaults with its default. */
export function goOnWithDefaults(
  loop: LoopState,
  now: Date = new Date(),
): LoopControlResult {
  const defaults = loopDefaults(loop);
  if (defaults.length === 0) {
    return {
      ok: false,
      error:
        "No waiting question has a default: answer the questions, or stop the loop.",
    };
  }
  let next = loop;
  for (const d of defaults) {
    const result = answerLoop(
      next,
      { questionId: d.questionId, text: d.text },
      now,
    );
    if (!result.ok) return result;
    next = result.loop;
  }
  return { ok: true, loop: next };
}

export interface LoopRejection {
  previous: LoopPreviousPlan;
  /** The item that still runs; missing when the loop stops at once */
  nextItemId?: string;
  /** What Reject does, in words */
  description: string;
}

export interface LoopFileRestore {
  /** The plan file the session has after Reject; undefined for none */
  planFile: string | undefined;
  /** What to write to it first; missing when nothing is written */
  markdown?: string;
  /** What happens to the files, in words */
  note: string;
}

/**
 * What Reject does with the plan file. `planFile` is the session's now. A
 * file that was not read before the re-plan cannot be put back, and one that
 * holds the rejected plan is not left as the session's: item prompts name it.
 */
export function replanFileRestore(
  previous: LoopPreviousPlan,
  planFile: string | undefined,
): LoopFileRestore {
  const { file } = previous;
  if (!file) {
    return {
      planFile: undefined,
      note: planFile
        ? " There was no plan file before the re-plan: the file it wrote stays on disk with the new plan, and the loop stops using it."
        : "",
    };
  }
  if (file.markdown !== undefined) {
    return {
      planFile: file.uri,
      markdown: file.markdown,
      note: " The plan file goes back to what it was before the re-plan.",
    };
  }
  return file.uri === planFile
    ? {
        planFile: undefined,
        note: " The plan file could not be read before the re-plan, so it cannot be put back and it still holds the new plan: the loop stops using it. Edit it by hand if you want to keep using it.",
      }
    : {
        planFile: file.uri,
        note: " The plan file could not be read before the re-plan, so nothing is written to it: the loop goes back to using it.",
      };
}

/**
 * What Reject on the re-plan's card does; undefined when it is not offered.
 * `planFile` is the session's plan file now.
 */
export function replanRejection(
  loop: LoopState,
  planFile: string | undefined,
): LoopRejection | undefined {
  const previous = loop.replanned?.previous;
  if (loop.status !== "awaiting_plan" || !previous) return undefined;
  const next = nextRunnableItem(loop, previous.plan);
  const { note } = replanFileRestore(previous, planFile);
  return {
    previous,
    ...(next ? { nextItemId: next.id } : {}),
    description: next
      ? `Keeps the previous plan. The loop runs item ${next.id} (${next.text}) and then stops.${note}`
      : `Keeps the previous plan and stops now: no item of it can run.${note}`,
  };
}

/**
 * The person rejected the re-plan. The host restores the task list
 * (`replanRejection(...).previous`) and the plan file (replanFileRestore)
 * first; this moves the loop on: it runs the next item of the kept plan and
 * stops, or stops at once. The notes and reminders the re-plan was given wait
 * again. `history` is the chat's, to remember the cards that were rejected.
 */
export function rejectReplan(
  loop: LoopState,
  ctx: LoopContext,
  history: ChatHistoryItem[] = [],
): LoopControlResult {
  const rejection = replanRejection(loop, undefined);
  if (!rejection) {
    return { ok: false, error: "No re-planned plan can be rejected" };
  }
  const since = loop.waitingSince
    ? new Date(loop.waitingSince).getTime()
    : ctx.now.getTime();
  const { historyIndex, startedAt, answerIds = [] } = rejection.previous;
  const planCalls = history
    .slice(historyIndex)
    .flatMap((item) => item.toolCallStates ?? [])
    .filter((tc) => tc.toolCall.function.name === "present_plan")
    .map((tc) => tc.toolCallId);
  const kept: LoopState = {
    ...loop,
    ...releasedReminders(loop, startedAt ? [startedAt] : []),
    answers: loop.answers.map((a) =>
      answerIds.includes(a.id) ? { ...a, delivered: false } : a,
    ),
    status: "running",
    waitingSince: undefined,
    waitedMs:
      (loop.waitedMs ?? 0) + Math.max(0, ctx.now.getTime() - since) ||
      undefined,
    replanned: undefined,
    replanReason: undefined,
    repairItemId: undefined,
    replanRequested: false,
    checkInDue: undefined,
    doneSinceReplan: 0,
    ...(planCalls.length
      ? {
          rejectedPlanCalls: [...(loop.rejectedPlanCalls ?? []), ...planCalls],
        }
      : {}),
  };
  return {
    ok: true,
    loop: rejection.nextItemId
      ? { ...kept, lastItemId: rejection.nextItemId }
      : stopLoop(
          kept,
          "stopped",
          "You rejected the re-plan. The loop kept the previous plan; no item of it could run.",
          undefined,
          ctx.now,
        ),
  };
}

export interface RoundsRaise {
  /** The limit now */
  current: number;
  /** Rounds the loop has used */
  used: number;
  /** The limit offered: the level's own rounds more, within the bound */
  proposed: number;
  /** The highest limit there is */
  max: number;
}

/**
 * A loop stopped by its rounds limit would stop again at once: the raise it
 * is offered. Undefined for any other loop.
 */
export function roundsRaise(loop: LoopState): RoundsRaise | undefined {
  if (
    loop.status !== "stopped" ||
    loop.stopReason !== "rounds" ||
    loop.round < loop.budget.maxRounds
  ) {
    return undefined;
  }
  const max = LOOP_BUDGET_BOUNDS.maxRounds.max;
  const step = LOOP_AUTONOMY[loop.autonomy ?? "auto"].budget.maxRounds;
  return {
    current: loop.budget.maxRounds,
    used: loop.round,
    proposed: Math.min(max, loop.round + step),
    max,
  };
}

/** Said when the limit cannot be raised any further. */
export function roundsAtMaximum(raise: RoundsRaise): string {
  return `${raise.max} rounds is the highest limit: close the loop and plan the remaining to-dos again.`;
}

/** Resumes a rounds-stopped loop with a higher limit. */
export function resumeWithRounds(
  loop: LoopState,
  rounds: number,
  ctx: LoopContext,
): LoopControlResult {
  const raise = roundsRaise(loop);
  if (!raise) {
    return { ok: false, error: "The loop did not stop at its rounds limit" };
  }
  if (raise.used >= raise.max) {
    return { ok: false, error: roundsAtMaximum(raise) };
  }
  if (!(rounds > raise.used)) {
    return {
      ok: false,
      error: `${raise.used} rounds are used: choose a limit from ${raise.used + 1} to ${raise.max}.`,
    };
  }
  const limited = setLoopBudget(loop, { maxRounds: rounds });
  if (!limited.ok) return limited;
  return { ok: true, loop: resumeLoop(limited.loop, ctx) };
}

export interface LoopWaitingFor {
  /** "Waiting for your answer to q1" */
  text: string;
  /** ISO time the wait began; missing on loops saved before it was kept */
  since?: string;
}

const STOP_WORDS: Partial<Record<LoopStopReason, string>> = {
  tokens: "token budget used up",
  time: "time budget used up",
  failures: "too many items failed in a row",
  no_progress: "no progress",
};

function waitingQuestions(loop: LoopState): string {
  const open = loop.questions.filter(holdsItem);
  const only = open.length === 1 ? open[0] : undefined;
  if (only?.overBudget) {
    return `Waiting for your choice at item ${only.itemId}'s limit (${only.id})`;
  }
  if (only?.kind === "approval") {
    return `Waiting for your approval (${only.id})`;
  }
  if (only) return `Waiting for your answer to ${only.id}`;
  const approvals = open.filter((q) => q.kind === "approval").length;
  const answers = open.length - approvals;
  const parts = [
    ...(answers ? [`${answers} answer${answers === 1 ? "" : "s"}`] : []),
    ...(approvals
      ? [`${approvals} approval${approvals === 1 ? "" : "s"}`]
      : []),
  ];
  return parts.length
    ? `Waiting for you: ${parts.join(", ")}`
    : "Waiting for you";
}

/** What the loop waits on the person for; undefined when it does not wait. */
export function loopWaitingFor(loop: LoopState): LoopWaitingFor | undefined {
  switch (loop.status) {
    case "waiting":
      return { text: waitingQuestions(loop), since: loop.waitingSince };
    case "awaiting_plan":
      return {
        text: loop.replanned?.previous
          ? "Waiting for you to accept or reject the new plan"
          : "Waiting for you to accept the new plan",
        since: loop.waitingSince,
      };
    case "stopped": {
      if (loop.stopReason === "done") return undefined;
      const why = loop.stopReason && STOP_WORDS[loop.stopReason];
      const text = isLoopPaused(loop)
        ? "Paused: waiting for you to choose Loop and resume"
        : roundsRaise(loop)
          ? "Waiting for you to raise the rounds limit"
          : `Waiting for you to resume or close${why ? ` (${why})` : ""}`;
      return { text, since: loop.stoppedAt };
    }
    default:
      return undefined;
  }
}

/** "45s", "12m", "1h 05m": how long since `since`. */
export function formatWaited(since: string, now: Date): string {
  const seconds = Math.max(
    0,
    Math.floor((now.getTime() - new Date(since).getTime()) / 1000),
  );
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
