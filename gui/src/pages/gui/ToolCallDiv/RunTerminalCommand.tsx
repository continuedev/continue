// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToolCallState } from "core";
import { UnifiedTerminalCommand } from "../../../components/UnifiedTerminal/UnifiedTerminal";
import {
  TERMINAL_BACKGROUND_STATUS,
  TERMINAL_FAILED_STATUS,
} from "../../../components/UnifiedTerminal/terminalStatus";

interface RunTerminalCommandToolCallProps {
  command: string;
  toolCallState: ToolCallState;
  toolCallId: string | undefined;
}

export function RunTerminalCommand(props: RunTerminalCommandToolCallProps) {
  // For errored status, show any output (error messages)
  // Otherwise look for terminal output specifically
  const isErrored = props.toolCallState.status === "errored";
  const outputItem = isErrored
    ? props.toolCallState.output?.[0] // Get first output item for errors
    : props.toolCallState.output?.find((item) => item.name === "端末");

  const statusMessage = outputItem?.status || "";
  const isRunning = props.toolCallState.status === "calling";

  // Determine status type
  let statusType: "running" | "completed" | "failed" | "background" =
    "completed";
  if (isRunning) {
    statusType = "running";
  } else if (isErrored || TERMINAL_FAILED_STATUS.test(statusMessage)) {
    statusType = "failed";
  } else if (statusMessage?.includes(TERMINAL_BACKGROUND_STATUS)) {
    statusType = "background";
  }

  // バックグラウンド実行では resolve 結果（ツールコール ID のみ）が callToolById で
  // output に書き戻されるため、端末出力として素の ID を表示する隙間ができる。
  // ID をそのまま content に持つ background 状態は空欄扱いにする（LLM 用本文は
  // resolvedOutput 経由で別途 ID を返しており、この表示はそれに影響しない）。
  const rawContent = outputItem?.content || "";
  const terminalContent =
    statusType === "background" &&
    props.toolCallId !== undefined &&
    rawContent === props.toolCallId
      ? ""
      : rawContent;

  return (
    <UnifiedTerminalCommand
      command={props.command}
      output={terminalContent}
      status={statusType}
      statusMessage={statusMessage}
      toolCallState={props.toolCallState}
      toolCallId={props.toolCallId}
    />
  );
}
