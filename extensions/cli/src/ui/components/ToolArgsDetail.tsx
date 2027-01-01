import { Box, Text } from "ink";
import React from "react";

import { toolCallDisplayRows } from "../toolCallDisplay.js";

import { ToolArgRows } from "./ToolArgRows.js";

export { formatArgValue } from "../toolCallDisplay.js";

/**
 * Every argument of the call waiting for approval, in full and masked for
 * display, so that a command or URL the preview shortens is still there to
 * read before answering. Display only: the call gets the real arguments.
 */
export const ToolArgsDetail: React.FC<{
  toolName?: string;
  toolArgs: unknown;
}> = ({ toolName, toolArgs }) => {
  if (toolCallDisplayRows(toolName, toolArgs).length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text color="dim" wrap="wrap">
        Exactly what will be run:
      </Text>
      <ToolArgRows toolName={toolName} toolArgs={toolArgs} all />
    </Box>
  );
};
