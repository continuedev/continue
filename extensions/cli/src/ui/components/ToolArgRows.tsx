import { Box, Text } from "ink";
import React from "react";

import {
  leftoverDisplayRows,
  toolCallDisplayRows,
  type ToolArgRow,
} from "../toolCallDisplay.js";

interface ToolArgRowsProps {
  toolName?: string;
  toolArgs: unknown;
  /** Text already on screen (the title), so a path or command is not repeated */
  alreadyShown?: string;
  /** When true, every labeled argument is listed, including ones the title has */
  all?: boolean;
}

const Rows: React.FC<{ rows: ToolArgRow[] }> = ({ rows }) => {
  if (rows.length === 0) return null;
  return (
    <Box flexDirection="column">
      {rows.map((row) => (
        <Box key={row.label} flexDirection="column" paddingLeft={2}>
          <Text color="dim" wrap="wrap">
            {row.label}:
          </Text>
          <Box paddingLeft={2}>
            <Text wrap="wrap">{row.value}</Text>
          </Box>
        </Box>
      ))}
    </Box>
  );
};

/**
 * Labeled arguments of a tool call, wrapping so a narrow terminal still
 * shows the whole value.
 */
export const ToolArgRows: React.FC<ToolArgRowsProps> = ({
  toolName,
  toolArgs,
  alreadyShown,
  all = false,
}) => {
  const rows = all
    ? toolCallDisplayRows(toolName, toolArgs)
    : leftoverDisplayRows(toolName, toolArgs, alreadyShown);
  return <Rows rows={rows} />;
};
