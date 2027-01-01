import type { ChatHistoryItem } from "core/index.js";
import { maskNamedForDisplay } from "core/tools/permissions/displayMask.js";
import { Box, Text } from "ink";
import React, { useEffect, useState } from "react";

import { ToolCallTitle } from "../../tools/ToolCallTitle.js";
import { primaryAction } from "../currentAction.js";
import {
  isToolArgumentsExpanded,
  lastToolCall,
  onToolArgumentsExpandedChange,
  toolArgumentLines,
} from "../toolArgumentsExpand.js";

const STATE_TEXT = {
  generating: "arguments arriving",
  generated: "waiting",
  calling: "running",
  done: "done",
  errored: "failed",
  canceled: "cancelled",
} as const;

function useToolArgumentsOpen(): boolean {
  const [open, setOpen] = useState(isToolArgumentsExpanded);
  useEffect(() => onToolArgumentsExpandedChange(setOpen), []);
  return open;
}

/**
 * Ctrl+O: the arguments of the action in progress, else of the newest call,
 * in full above the prompt. The transcript shows a call as one line
 * with its first argument; this is every argument, masked for display.
 */
export const ToolArgumentsPanel: React.FC<{
  chatHistory: readonly ChatHistoryItem[];
  /** A permission prompt is open */
  waiting?: boolean;
}> = ({ chatHistory, waiting = false }) => {
  const open = useToolArgumentsOpen();
  if (!open) return null;
  // The action the line names, when one is in progress, else the newest
  const call =
    primaryAction(chatHistory, waiting)?.call ?? lastToolCall(chatHistory);
  if (!call) {
    return (
      <Box paddingLeft={1}>
        <Text color="dim">Nothing to show yet · ctrl+o hides this line</Text>
      </Box>
    );
  }
  const lines = toolArgumentLines(call.parsedArgs);
  return (
    <Box flexDirection="column">
      <Box paddingLeft={1}>
        <Text color="dim">Arguments of </Text>
        <Text wrap="truncate-end">
          <ToolCallTitle
            toolName={call.toolCall.function.name}
            args={maskNamedForDisplay(call.parsedArgs)}
          />
        </Text>
        <Text color="dim">
          {" "}
          · {STATE_TEXT[call.status]} · ctrl+o hides them
        </Text>
      </Box>
      {lines.length === 0 ? (
        <Box paddingLeft={3}>
          <Text color="dim">This action has no arguments.</Text>
        </Box>
      ) : (
        lines.map((line, index) => (
          <Box key={index} paddingLeft={3}>
            <Text wrap="truncate-end">{line}</Text>
          </Box>
        ))
      )}
    </Box>
  );
};
