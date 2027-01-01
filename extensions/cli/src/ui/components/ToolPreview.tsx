import { maskCommandForDisplay } from "core/tools/permissions/displayMask.js";
import { revealHidden } from "core/util/hiddenCharacters.js";
import { Box, Text } from "ink";
import React from "react";

import { getToolDisplayName } from "../../tools/index.js";
import { ToolCallPreview } from "../../tools/types.js";
import { ColoredDiff } from "../ColoredDiff.js";
import {
  isTerminalTool,
  isWillRunPreview,
  toolCallDisplayRows,
} from "../toolCallDisplay.js";

import { ChecklistDisplay } from "./ChecklistDisplay.js";

interface ToolPreviewProps {
  toolCallPreview?: ToolCallPreview[];
  toolName: string;
  toolArgs: any;
}

const META_LABELS = new Set(["cwd", "background", "id"]);

/**
 * Generates a preview of what a tool will do based on its arguments
 */
export const ToolPreview: React.FC<ToolPreviewProps> = ({
  toolCallPreview,
  toolName,
  toolArgs,
}) => {
  const terminal = isTerminalTool(toolName);
  const rows = terminal ? toolCallDisplayRows(toolName, toolArgs) : [];
  const command = rows.find((row) => row.label === "command")?.value;
  const meta = rows.filter((row) => META_LABELS.has(row.label));

  const terminalBlock =
    terminal && command !== undefined ? (
      <Box flexDirection="column">
        <Box>
          <Text color="dim">⎿ </Text>
          <Text color="dim">Will run:</Text>
        </Box>
        <Box paddingLeft={2}>
          <Text wrap="wrap">{revealHidden(command).text}</Text>
        </Box>
        {meta.map((row) => (
          <Box key={row.label} paddingLeft={2}>
            <Text color="dim" wrap="wrap">
              {row.label}: {revealHidden(row.value).text}
            </Text>
          </Box>
        ))}
      </Box>
    ) : null;

  if (toolCallPreview) {
    const rest = terminal
      ? toolCallPreview.filter(
          (preview) =>
            preview.type !== "text" || !isWillRunPreview(preview.content),
        )
      : toolCallPreview;
    return (
      <Box display={"flex"} flexDirection="column" marginTop={1}>
        {terminalBlock}
        {rest.map((preview, index) => {
          if (preview.type === "text") {
            return (
              <Box key={index} paddingLeft={preview.paddingLeft ?? 0}>
                {index === 0 && !terminalBlock && <Text color="dim">⎿ </Text>}
                <Text color={preview.color ?? "dim"} wrap="wrap">
                  {revealHidden(maskCommandForDisplay(preview.content)).text}
                </Text>
              </Box>
            );
          } else if (preview.type === "checklist") {
            return (
              <Box key={index}>
                <ChecklistDisplay
                  content={`Task list status:\n${preview.content}`}
                />
              </Box>
            );
          } else {
            return <ColoredDiff key={index} diffContent={preview.content} />;
          }
        })}
      </Box>
    );
  }

  if (terminalBlock) {
    return (
      <Box flexDirection="column" marginTop={1}>
        {terminalBlock}
      </Box>
    );
  }

  let message = `Will call ${getToolDisplayName(toolName)}`;
  const argCount = Object.keys(toolArgs || {}).length;
  if (argCount > 0) {
    message += ` with ${argCount} argument${argCount === 1 ? "" : "s"}`;
  }

  return (
    <Box>
      <Text color="dim">⎿ </Text>
      <Text color="dim" wrap="wrap">
        {message}
      </Text>
    </Box>
  );
};
