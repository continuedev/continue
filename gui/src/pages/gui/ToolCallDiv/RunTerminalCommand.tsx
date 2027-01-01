import { ToolCallState } from "core";
import { maskArgsForDisplay } from "core/tools/permissions/displayMask";
import { UnifiedTerminalCommand } from "../../../components/UnifiedTerminal/UnifiedTerminal";
import {
  terminalStatusType,
  type TerminalStatusType,
} from "../../../components/UnifiedTerminal/terminalStatus";

interface RunTerminalCommandToolCallProps {
  command: string;
  toolCallState: ToolCallState;
  toolCallId: string | undefined;
}

const SHOWN = new Set([
  "command",
  "cwd",
  "workdir",
  "directory",
  "waitForCompletion",
]);

function cwdOf(args: Record<string, unknown>): string | undefined {
  for (const key of ["cwd", "workdir", "directory"]) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function isBackground(value: unknown): boolean {
  if (value === false) return true;
  return typeof value === "string" && value.toLowerCase() === "false";
}

function leftoverArgs(
  args: Record<string, unknown>,
): { label: string; value: string }[] {
  const masked = maskArgsForDisplay(args);
  const rows: { label: string; value: string }[] = [];
  for (const [key, value] of Object.entries(masked)) {
    if (
      SHOWN.has(key) ||
      value === undefined ||
      value === null ||
      value === ""
    ) {
      continue;
    }
    const text =
      typeof value === "string"
        ? value
        : typeof value === "number" || typeof value === "boolean"
          ? String(value)
          : JSON.stringify(value);
    if (text) rows.push({ label: key, value: text });
  }
  return rows;
}

export function RunTerminalCommand(props: RunTerminalCommandToolCallProps) {
  // For errored status, show any output (error messages)
  // Otherwise look for terminal output specifically
  const isErrored = props.toolCallState.status === "errored";
  const outputItem = isErrored
    ? props.toolCallState.output?.[0] // Get first output item for errors
    : props.toolCallState.output?.find((item) => item.name === "Terminal");

  const terminalContent = outputItem?.content || "";
  const statusMessage = outputItem?.status || "";
  const isRunning = props.toolCallState.status === "calling";

  // Determine status type
  let statusType: TerminalStatusType = "completed";
  if (isErrored) statusType = "failed";
  statusType = terminalStatusType(statusMessage, statusType, isRunning);

  const raw = props.toolCallState.parsedArgs;
  const args: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const cwd = cwdOf(args);
  const background = isBackground(args.waitForCompletion);
  const extraArgs = leftoverArgs(args);

  return (
    <UnifiedTerminalCommand
      command={props.command}
      output={terminalContent}
      displayOutput={outputItem?.commandOutput?.display}
      status={statusType}
      statusMessage={statusMessage}
      toolCallState={props.toolCallState}
      toolCallId={props.toolCallId}
      commandOutput={outputItem?.commandOutput}
      cwd={cwd}
      background={background}
      extraArgs={extraArgs}
    />
  );
}
