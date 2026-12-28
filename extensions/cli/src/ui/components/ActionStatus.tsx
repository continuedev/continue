import type { PromptProgress } from "core/index.js";
import { readingStatus, type OutputReading } from "core/llm/outputRate.js";
import { formatPromptProgress } from "core/llm/promptProgressText.js";
import { Box, Text } from "ink";
import React, { useEffect, useState, useSyncExternalStore } from "react";

import type { OutputReadingStore } from "../../stream/outputMeter.js";
import { READING_REPLY_MESSAGE } from "../activityStatus.js";
import { LoadingAnimation } from "../LoadingAnimation.js";
import { Timer } from "../Timer.js";

/**
 * The spinner text while a reply is awaited: the recovery hold, else how far
 * a local server has read the prompt ("Reading the prompt: 140k of 300k
 * tokens, 120k from the cache, about 40 s left", the IDE's line), else
 * nothing.
 */
function spinnerMessage(
  isReadingReply: boolean,
  promptProgress: PromptProgress | undefined,
): string {
  if (isReadingReply) return READING_REPLY_MESSAGE;
  if (promptProgress) return formatPromptProgress(promptProgress);
  return "";
}

/** The rate and the silence are read from the clock this often. */
const OUTPUT_TICK_MS = 1000;

interface ActionStatusProps {
  visible: boolean;
  startTime: number;
  message: string;
  /**
   * The streaming reply's output, for its rate and for a silence
   * (core/llm/outputRate.ts): a reading, or the store that holds the latest
   */
  output?: OutputReading | OutputReadingStore;
  showSpinner?: boolean;
  color?: string;
  loadingColor?: string;
  additionalHint?: string;
}

const noStore = {
  subscribe: () => () => {},
  get: () => undefined,
};

/**
 * "about 42 tok/s" while the reply streams, "no data for 15 s" when it has
 * gone quiet: the IDE's words and numbers (core/llm/outputRate.ts). It ticks
 * on its own clock, so the rate falls and goes between readings and is never
 * the last one kept. Text only: nothing moves, so there is no motion to
 * reduce.
 */
const OutputRate: React.FC<{ output: OutputReading | OutputReadingStore }> = ({
  output,
}) => {
  const store = "subscribe" in output ? output : noStore;
  const held = useSyncExternalStore(store.subscribe, store.get);
  const reading = "subscribe" in output ? held : output;
  const [, tick] = useState(0);
  const active = !!reading;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => tick((n) => n + 1), OUTPUT_TICK_MS);
    return () => clearInterval(id);
  }, [active]);
  const status = readingStatus(reading, Date.now());
  const text = status.noData ?? status.rate;
  return text ? <Text color="dim">{text}</Text> : null;
};

const ActionStatus: React.FC<ActionStatusProps> = ({
  visible,
  startTime,
  message,
  showSpinner = false,
  color = "dim",
  loadingColor = "green",
  additionalHint,
  output,
}) => {
  if (!visible) return null;

  return (
    <Box paddingX={1} flexDirection="row" gap={1}>
      {showSpinner && <LoadingAnimation color={loadingColor} visible={true} />}
      <Text color={color}>{message}</Text>
      <Text color="dim">(</Text>
      <Timer startTime={startTime} />
      <Text color="dim">• esc to interrupt</Text>
      {additionalHint && <Text color="dim">• {additionalHint}</Text>}
      <Text color="dim">)</Text>
      {/* Last on the row: it comes, goes and changes width, and nothing
          after it can move */}
      {output && <OutputRate output={output} />}
    </Box>
  );
};

export { ActionStatus, OUTPUT_TICK_MS, READING_REPLY_MESSAGE, spinnerMessage };
