import { maskNamedForDisplay } from "core/tools/permissions/displayMask.js";
import { revealHidden } from "core/util/hiddenCharacters.js";
import { Box, Text } from "ink";
import React from "react";

import { toolCallDisplayRows } from "../toolCallDisplay.js";

import { ToolArgRows } from "./ToolArgRows.js";

export { formatArgValue } from "../toolCallDisplay.js";

/** Control and bidi characters in the model's text are written out. */
function revealForDisplay(value: unknown): unknown {
  if (typeof value === "string") return revealHidden(value).text;
  if (Array.isArray(value)) return value.map(revealForDisplay);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, nested]) => [
        revealHidden(key).text,
        revealForDisplay(nested),
      ]),
    );
  }
  return value;
}

/**
 * Every argument of the call waiting for approval, in full and masked for
 * display, so that a command or URL the preview shortens is still there to
 * read before answering. Display only: the call gets the real arguments.
 */
export const ToolArgsDetail: React.FC<{
  toolName?: string;
  toolArgs: unknown;
}> = ({ toolName, toolArgs }) => {
  const shown =
    toolArgs && typeof toolArgs === "object"
      ? revealForDisplay(maskNamedForDisplay(toolArgs))
      : toolArgs;
  if (toolCallDisplayRows(toolName, shown).length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text color="dim" wrap="wrap">
        Exactly what will be run:
      </Text>
      <ToolArgRows toolName={toolName} toolArgs={shown} all />
    </Box>
  );
};
