import type { LoopState } from "core/index.js";
import {
  describeLoopDefault,
  formatWaited,
  loopDefaults,
  loopWaitingFor,
  replanRejection,
  roundsAtMaximum,
  roundsRaise,
} from "core/util/loopWaiting.js";
import { Box, Text } from "ink";
import React, { useEffect, useState } from "react";

import {
  goOnWithLoopDefaults,
  rejectLoopPlan,
  resumeLoopWithRounds,
} from "../../loop/loopWaitingSession.js";
import { getSessionPlanFile } from "../../session.js";

/**
 * The waiting states in the terminal (core/util/loopWaiting.ts): what the
 * loop waits for and for how long, and the inbox rows that answer it.
 */

/**
 * How long the loop has waited. Its own clock, so that a passing second
 * changes this text only.
 */
export const WaitClock: React.FC<{ since: string }> = ({ since }) => {
  const [text, setText] = useState(() => formatWaited(since, new Date()));
  useEffect(() => {
    const tick = () => setText(formatWaited(since, new Date()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [since]);
  return <>{text}</>;
};

/** "Waiting for your answer to q1 · 4m", when the loop waits. */
export const LoopWaitingLine: React.FC<{ loop: LoopState }> = ({ loop }) => {
  const waiting = loopWaitingFor(loop);
  if (!waiting) return null;
  return (
    <Text color="yellow">
      {waiting.text}
      {waiting.since && (
        <>
          {" · "}
          <WaitClock since={waiting.since} />
        </>
      )}
    </Text>
  );
};

/** What the waiting rows would do, said before one is chosen. */
export const LoopWaitingNotes: React.FC<{ loop: LoopState }> = ({ loop }) => {
  const defaults = loopDefaults(loop);
  const rejection = replanRejection(loop, getSessionPlanFile());
  const raise = roundsRaise(loop);
  return (
    <Box flexDirection="column">
      {defaults.length > 0 && (
        <>
          <Text color="dim">Go on with defaults answers:</Text>
          {defaults.map((d) => (
            <Text key={d.questionId} color="dim">
              {"  "}
              {describeLoopDefault(d)}
            </Text>
          ))}
        </>
      )}
      {rejection && (
        <Text color="dim">
          Reject {rejection.description[0].toLowerCase()}
          {rejection.description.slice(1)}
        </Text>
      )}
      {raise && raise.used >= raise.max && (
        <Text color="yellow">{roundsAtMaximum(raise)}</Text>
      )}
    </Box>
  );
};

export type WaitingAction =
  | { kind: "defaults" }
  | { kind: "reject" }
  | { kind: "raise"; to: number; from?: number }
  | { kind: "rounds"; from: number };

/**
 * The inbox rows of the waiting states: those that come first, and those that
 * stand where "Continue" and "Resume" do. A rounds stop gets no plain resume,
 * which would stop again at once.
 */
export function waitingActions(loop: LoopState): {
  first: WaitingAction[];
  afterContinue: (WaitingAction | { kind: "resume" })[];
} {
  const afterContinue: (WaitingAction | { kind: "resume" })[] = [];
  if (replanRejection(loop, getSessionPlanFile()))
    afterContinue.push({ kind: "reject" });
  const raise = roundsRaise(loop);
  if (raise && raise.used < raise.max) {
    afterContinue.push(
      { kind: "raise", from: raise.current, to: raise.proposed },
      { kind: "rounds", from: raise.current },
    );
  } else if (loop.status === "stopped" && !raise) {
    afterContinue.push({ kind: "resume" });
  }
  return {
    first: loopDefaults(loop).length > 0 ? [{ kind: "defaults" }] : [],
    afterContinue,
  };
}

export function waitingActionLabel(action: WaitingAction): string {
  switch (action.kind) {
    case "defaults":
      return "Go on with defaults";
    case "reject":
      return "Reject the new plan";
    case "raise":
      return `Resume with the rounds limit raised from ${action.from} to ${action.to}`;
    case "rounds":
      return `Resume with another rounds limit (now ${action.from})`;
  }
}

/** The text prompt for another limit, prefilled with the proposed one. */
export function roundsPrompt(
  loop: LoopState,
): { label: string; value: string } | undefined {
  const raise = roundsRaise(loop);
  if (!raise) return undefined;
  return {
    label: `Rounds limit: ${raise.current}, all used. New limit (${raise.used + 1} to ${raise.max}):`,
    value: String(raise.proposed),
  };
}

/** Runs a waiting row and returns the feedback line. */
export function runWaitingAction(
  action: Exclude<WaitingAction, { kind: "rounds" }>,
): string {
  const [result, done] =
    action.kind === "defaults"
      ? [goOnWithLoopDefaults(), "Going on with the defaults."]
      : action.kind === "reject"
        ? [rejectLoopPlan(), "Kept the previous plan."]
        : [resumeLoopWithRounds(action.to), "Resumed."];
  return result.ok ? done : result.error;
}
