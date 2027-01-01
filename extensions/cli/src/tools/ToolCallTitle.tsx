import { maskNamedForDisplay } from "core/tools/permissions/displayMask.js";
import { revealHidden } from "core/util/hiddenCharacters.js";
import { Text } from "ink";
import React from "react";

import { formatToolArgument } from "./formatters.js";

import { getToolDisplayName } from "./index.js";

/**
 * Formats a tool call with its arguments for display
 * @param toolName The name of the tool
 * @param args The tool arguments
 * @returns A React node with bolded tool name like "<b>ToolName</b>(arg)" or just "<b>ToolName</b>" if no args
 */
export function ToolCallTitle(props: { toolName: string; args?: any }) {
  const { toolName } = props;
  // Display only: the tool is called with the real arguments
  const args = props.args ? maskNamedForDisplay(props.args) : props.args;

  // A server names its own tools
  const displayName = revealHidden(getToolDisplayName(toolName)).text;

  if (!args || Object.keys(args).length === 0) {
    return <Text bold>{displayName}</Text>;
  }

  // Get the first argument value if it's a simple one
  let formattedValue = "";
  const [key, value] = Object.entries(args)[0];
  if (
    key.toLowerCase().includes("path") ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    formattedValue = formatToolArgument(value);
  } else if (typeof value === "string") {
    // The whole value, wrapping in a narrow terminal: a command cut at the
    // first line or at the window edge cannot be read before it is approved.
    formattedValue = value;
  }

  return (
    <Text wrap="wrap">
      <Text bold>{displayName}</Text>
      {formattedValue ? `(${revealHidden(formattedValue).text})` : ""}
    </Text>
  );
}
