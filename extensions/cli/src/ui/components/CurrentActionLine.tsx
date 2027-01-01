import type { ChatHistoryItem } from "core/index.js";
import { Box, Text } from "ink";
import React, { useEffect, useRef, useState } from "react";

import {
  ACTION_LINGER_MS,
  callOfTurn,
  currentActionText,
  primaryAction,
} from "../currentAction.js";

/**
 * The action in progress, on a row of its own above the prompt. The row is
 * kept for the whole turn, with or without an action, so the prompt does not
 * move as actions come and go.
 */
export const CurrentActionLine: React.FC<{
  chatHistory: readonly ChatHistoryItem[];
  /** A turn is under way */
  active: boolean;
  /** A permission prompt is open */
  waiting: boolean;
}> = ({ chatHistory, active, waiting }) => {
  const action = active ? primaryAction(chatHistory, waiting) : undefined;
  const running = action?.call.status === "calling";
  // When each call was first seen running: its elapsed time counts from there
  const started = useRef(new Map<string, number>());
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  // The call that was on the line when it ended stays for a moment, saying
  // how it ended, so an action that took a blink is still seen
  const [lingering, setLingering] = useState<string | undefined>(undefined);
  const lastId = useRef<string | undefined>(undefined);
  const currentId = action?.call.toolCallId;
  useEffect(() => {
    const previous = lastId.current;
    lastId.current = currentId;
    if (!previous || previous === currentId) return;
    const call = callOfTurn(chatHistory, previous);
    if (!call || call.status === "generated" || call.status === "calling") {
      return;
    }
    setLingering(previous);
    const id = setTimeout(
      () => setLingering((now) => (now === previous ? undefined : now)),
      ACTION_LINGER_MS,
    );
    return () => clearTimeout(id);
  }, [currentId]);

  if (!active) return null;

  let text = " ";
  const ended =
    !action && lingering ? callOfTurn(chatHistory, lingering) : undefined;
  if (ended) {
    text = currentActionText(ended, {
      waiting: false,
      others: 0,
      elapsedMs: 0,
    });
  } else if (action) {
    const id = action.call.toolCallId;
    const now = Date.now();
    if (running && !started.current.has(id)) started.current.set(id, now);
    text = currentActionText(action.call, {
      waiting,
      others: action.others,
      elapsedMs: now - (started.current.get(id) ?? now),
    });
  }
  return (
    <Box paddingX={1} height={1}>
      <Text color="dim" wrap="truncate-end">
        {text}
      </Text>
    </Box>
  );
};
