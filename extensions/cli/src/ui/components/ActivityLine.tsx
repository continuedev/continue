import type { PromptProgress } from "core/index.js";
import { readingStatus } from "core/llm/outputRate.js";
import { Box, Text } from "ink";
import React, { useEffect, useState } from "react";

import type { OutputReadingStore } from "../../stream/outputMeter.js";
import {
  describeActivity,
  formatActivityLine,
  type Approval,
  type RunningTool,
  type StepInfo,
} from "../activityStatus.js";
import type { ActivityStore } from "../activityStore.js";
import { LoadingAnimation } from "../LoadingAnimation.js";

/** Columns the spinner, its gap and the row's padding take. */
const CHROME_COLUMNS = 6;

interface ActivityLineProps {
  visible: boolean;
  /** When the turn began (ms since the epoch) */
  turnStart: number;
  /** What the stream has delivered; without it the step is "waiting" */
  store?: ActivityStore;
  /**
   * The streaming reply's output, for its rate (core/llm/outputRate.ts). It
   * is read on the row's own clock, so the rate falls and goes between
   * readings
   */
  output?: OutputReadingStore;
  running: RunningTool[];
  /** A row below names the running tool (CurrentActionLine) */
  toolsNamedBelow?: boolean;
  generated?: number;
  done?: number;
  approval?: Approval | null;
  /** Time spent in earlier prompts of this turn, which is not agent time */
  approvalMs?: number;
  recoveryHold?: boolean;
  promptProgress?: PromptProgress;
  /** Terminal width in columns */
  columns: number;
  /** A hint of the screen's, such as "ctrl+b to background" */
  extraHint?: string;
}

/**
 * The spinner row: what the turn is doing, with the step's own timer. It
 * draws again once a second, and at once when the phase changes (a tool
 * starts or ends, a prompt opens, the stream moves to another step).
 */
const ActivityLine: React.FC<ActivityLineProps> = ({
  visible,
  turnStart,
  store,
  output,
  running,
  toolsNamedBelow,
  generated,
  done,
  approval,
  approvalMs,
  recoveryHold,
  promptProgress,
  columns,
  extraHint,
}) => {
  const read = (): { now: number; step: StepInfo } => ({
    now: Date.now(),
    step: store?.snapshot() ?? { kind: "waiting", since: turnStart, chars: 0 },
  });
  const [tick, setTick] = useState(read);

  // What changes the phase, as one string: the row refreshes when it changes
  const phaseKey = [
    running.map((c) => c.id).join(","),
    approval ? `a${approval.since}` : "",
    recoveryHold ? "h" : "",
    promptProgress ? "p" : "",
    generated ?? 0,
    done ?? 0,
  ].join("|");

  useEffect(() => {
    if (!visible) return;
    const refresh = () => setTick(read());
    refresh();
    const interval = setInterval(refresh, 1000);
    const unsubscribe = store?.subscribe(refresh);
    return () => {
      clearInterval(interval);
      unsubscribe?.();
    };
    // `read` closes over store and turnStart only
  }, [visible, store, turnStart, phaseKey]);

  if (!visible) return null;

  const description = describeActivity({
    now: tick.now,
    turnStart,
    approvalMs,
    approval,
    running,
    toolsNamedBelow,
    generated,
    done,
    step: tick.step,
    recoveryHold,
    promptProgress,
  });
  // The rate belongs to the model's reply, not to a tool or a prompt
  if (["thinking", "writing", "tool-call"].includes(description.phase)) {
    description.rate = readingStatus(output?.get(), tick.now).rate;
  }
  const line = formatActivityLine(description, {
    width: columns - CHROME_COLUMNS - 1,
    extra: extraHint,
  });

  return (
    <Box paddingX={1} flexDirection="row" gap={1}>
      {!approval && <LoadingAnimation color="green" visible={true} />}
      <Text color="dim" wrap="truncate-end">
        {line}
      </Text>
    </Box>
  );
};

export { ActivityLine };
