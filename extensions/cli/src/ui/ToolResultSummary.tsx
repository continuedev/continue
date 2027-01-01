import path from "path";

import { refusalText } from "core/tools/refusalText.js";
import { Box, Text } from "ink";
import React from "react";

import { getToolDisplayName } from "src/tools/index.js";

import { ColoredDiff } from "./ColoredDiff.js";
import { ChecklistDisplay } from "./components/ChecklistDisplay.js";
import { commandIdFromResult } from "./toolCallDisplay.js";

const MAX_BASH_OUTPUT_LINES = 4;

interface ToolResultSummaryProps {
  toolName?: string;
  content: string;
}

const ToolResultBody: React.FC<ToolResultSummaryProps> = ({
  toolName,
  content,
}) => {
  if (!content) {
    return (
      <Box>
        <Text color="dim">⎿ </Text>
        <Text color="dim"> No output</Text>
      </Box>
    );
  }

  const lines = content.split("\n").length;
  const chars = content.length;
  const displayName = toolName ? getToolDisplayName(toolName) : "Tool";

  // TaskList and its Checklist alias answer with a one-line confirmation; the
  // list itself is shown in the tool call preview and above the prompt.
  if (toolName === "TaskList" || toolName === "Checklist") {
    if (content.startsWith("Task list status:")) {
      // A result saved by an older version, which echoed the list
      return (
        <Box flexDirection="column">
          <Box marginBottom={1}>
            <Text color="dim">⎿ </Text>
            <Text color="blue">Task List Updated</Text>
          </Box>
          <ChecklistDisplay content={content} />
        </Box>
      );
    }
    return (
      <Box>
        <Text color="dim">⎿ </Text>
        <Text color="blue">{content.split(" It is sent with")[0]}</Text>
      </Box>
    );
  }

  // Handle Write/Edit/MultiEdit with diff specially
  if (
    (toolName === "Write" || toolName === "Edit" || toolName === "MultiEdit") &&
    content.includes("Diff:\n")
  ) {
    const diffSection = content.split("Diff:\n")[1];
    if (diffSection) {
      return (
        <Box flexDirection="column">
          <Box>
            <Text color="dim">⎿ </Text>
            <Text color="green">
              {toolName === "Edit"
                ? " File edited successfully"
                : toolName === "MultiEdit"
                  ? " File edited successfully"
                  : " File written successfully"}
            </Text>
          </Box>
          <ColoredDiff diffContent={diffSection} />
        </Box>
      );
    }
  }

  // Handle terminal command output specially
  if (toolName === "Bash") {
    const isStderr = content.startsWith("Stderr:");
    const actualOutput = isStderr ? content.slice(7).trim() : content;
    const outputLines = actualOutput.split("\n");
    const commandId = commandIdFromResult(content);

    if (outputLines.length <= MAX_BASH_OUTPUT_LINES) {
      // Show actual output for MAX_BASH_OUTPUT_LINES lines or fewer
      return (
        <Box flexDirection="column">
          <Box>
            <Text color="dim">⎿ </Text>
            <Text color="dim" wrap="wrap">
              {" "}
              Terminal output:
              {commandId ? ` id ${commandId}` : ""}
            </Text>
          </Box>
          <Box paddingLeft={2}>
            <Text color={isStderr ? "red" : "white"} wrap="wrap">
              {actualOutput.trimEnd()}
            </Text>
          </Box>
        </Box>
      );
    } else {
      // Show first MAX_BASH_OUTPUT_LINES lines with ellipsis for more lines
      const firstLines = outputLines.slice(0, MAX_BASH_OUTPUT_LINES).join("\n");
      return (
        <Box flexDirection="column">
          <Box>
            <Text color="dim">⎿ </Text>
            <Text color="dim" wrap="wrap">
              {" "}
              Terminal output:
              {commandId ? ` id ${commandId}` : ""}
            </Text>
          </Box>
          <Box paddingLeft={2}>
            <Text color={isStderr ? "red" : "white"} wrap="wrap">
              {firstLines.trimEnd()}
            </Text>
          </Box>
          <Box paddingLeft={2}>
            <Text color="dim" wrap="wrap">
              ... +{outputLines.length - MAX_BASH_OUTPUT_LINES} lines
            </Text>
          </Box>
        </Box>
      );
    }
  }

  // show streaming output for subagent tool output
  if (toolName === "Subagent") {
    const metadataIndex = content.indexOf("<task_metadata>");
    const actualOutput =
      metadataIndex >= 0 ? content.slice(0, metadataIndex).trim() : content;

    if (!actualOutput) {
      return (
        <Box>
          <Text color="dim">⎿ </Text>
          <Text color="dim"> Subagent executing...</Text>
        </Box>
      );
    }

    const outputLines = actualOutput.split("\n");
    const MAX_TASK_OUTPUT_LINES = 20;

    if (outputLines.length <= MAX_TASK_OUTPUT_LINES) {
      return (
        <Box flexDirection="column">
          <Box>
            <Text color="dim">⎿ </Text>
            <Text color="dim"> Subagent output:</Text>
          </Box>
          <Box paddingLeft={2}>
            <Text>{actualOutput.trimEnd()}</Text>
          </Box>
        </Box>
      );
    } else {
      const lastLines = outputLines.slice(-MAX_TASK_OUTPUT_LINES).join("\n");
      return (
        <Box flexDirection="column">
          <Box>
            <Text color="dim">⎿ </Text>
            <Text color="dim"> Subagent output:</Text>
          </Box>
          <Box paddingLeft={2}>
            <Text color="dim">
              ... +{outputLines.length - MAX_TASK_OUTPUT_LINES} lines
            </Text>
          </Box>
          <Box paddingLeft={2}>
            <Text>{lastLines.trimEnd()}</Text>
          </Box>
        </Box>
      );
    }
  }

  // Handle all other cases with text summary
  const getSummary = () => {
    // Check if this is a user cancellation first
    if (refusalText.isDeclined(content)) {
      return "Cancelled by user";
    }

    // Check if it was an error
    if (content.startsWith("Error")) {
      const lines = content.split("\n");
      return `Error: ${lines[0]}${lines.length > 1 ? "..." : ""}`;
    }

    // Convert absolute paths to relative paths from workspace root
    const formatPath = (filePath: string) => {
      if (path.isAbsolute(filePath)) {
        const workspaceRoot = process.cwd();
        const relativePath = path.relative(workspaceRoot, filePath);
        return relativePath || filePath;
      }
      return filePath;
    };

    // Handle specific tool output formatting
    switch (toolName) {
      case "Read":
        // Try to extract file path from content if it contains line numbers
        if (content.includes("→")) {
          const pathMatch = content.match(/^(.+?):/);
          const filePath = pathMatch ? pathMatch[1] : "file";
          return `${displayName} ${formatPath(filePath)} (${lines} lines)`;
        }
        return `${displayName} tool output (${lines} lines)`;

      case "Write":
        return content.includes("Successfully created file")
          ? "File created successfully"
          : "File updated successfully";

      case "Edit":
        return "File edited successfully";

      case "MultiEdit":
        return "File edited successfully";

      case "List":
        return `Listed ${lines} ${lines === 1 ? "item" : "items"}`;

      case "Search":
        return `Found ${lines} ${lines === 1 ? "match" : "matches"}`;

      case "Diff":
        return `Diff output (${lines} lines)`;

      default:
        // Fallback for all tools using display name
        if (chars > 1000) {
          return `${displayName} output: ${lines} lines, ${chars} characters`;
        } else if (lines > 10) {
          return `${displayName} output: ${lines} lines`;
        } else {
          return content.slice(0, 100) + (content.length > 100 ? "..." : "");
        }
    }
  };

  return (
    <Box>
      <Text color="dim">⎿ </Text>
      <Text color="dim" wrap="wrap">
        {" "}
        {getSummary()}
      </Text>
    </Box>
  );
};

/** What a PostToolUse hook said about a result (stream/toolHooks.ts). */
const HOOK_FLAG = "A hook flagged this result: ";

/**
 * The reasons a hook gave for flagging a result. The summary line above them
 * shows a count or the first characters only, so a reason is printed whole,
 * wrapped, on lines of its own.
 */
export function hookFlags(content: string): string[] {
  const marker = content.lastIndexOf("\n[Hook output]\n");
  if (marker === -1) return [];
  return content
    .slice(marker)
    .split("\n")
    .filter((line) => line.startsWith(HOOK_FLAG));
}

const ToolResultSummary: React.FC<ToolResultSummaryProps> = (props) => {
  const flags = hookFlags(props.content ?? "");
  if (flags.length === 0) return <ToolResultBody {...props} />;
  return (
    <Box flexDirection="column">
      <ToolResultBody {...props} />
      {flags.map((flag, i) => (
        <Box key={i} paddingLeft={2}>
          <Text color="yellow" wrap="wrap">
            {flag}
          </Text>
        </Box>
      ))}
    </Box>
  );
};

export { ToolResultSummary };
