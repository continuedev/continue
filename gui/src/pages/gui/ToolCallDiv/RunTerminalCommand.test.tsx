// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { render, screen } from "@testing-library/react";
import type { ToolCallState } from "core";
import { describe, expect, it, vi } from "vitest";
import { RunTerminalCommand } from "./RunTerminalCommand";

// Mock the UnifiedTerminalCommand component since it requires Redux
vi.mock("../../../components/UnifiedTerminal/UnifiedTerminal", () => ({
  UnifiedTerminalCommand: ({
    command,
    output,
    status,
    statusMessage,
    _toolCallState,
    _toolCallId,
  }: any) => (
    <div data-testid="unified-terminal">
      <div data-testid="command">{command}</div>
      <div data-testid="output">{output}</div>
      <div data-testid="status">{status}</div>
      <div data-testid="status-message">{statusMessage}</div>
    </div>
  ),
}));

describe("RunTerminalCommand", () => {
  it("should display error message when tool call is errored", () => {
    const erroredToolCallState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: 'find "echo hello"' }),
        },
      },
      status: "errored",
      parsedArgs: { command: 'find "echo hello"' },
      output: [
        {
          name: "Security Policy Violation",
          description: "Command Disabled",
          content: "そのコマンドは使用できません。",
          icon: "problems",
          hidden: false,
        },
      ],
    };

    render(
      <RunTerminalCommand
        command='find "echo hello"'
        toolCallState={erroredToolCallState}
        toolCallId="test-id"
      />,
    );

    // Check that the error message is displayed in the output
    const outputElement = screen.getByTestId("output");
    expect(outputElement.textContent).toContain(
      "そのコマンドは使用できません。",
    );

    // Check that status is set to failed
    const statusElement = screen.getByTestId("status");
    expect(statusElement.textContent).toBe("failed");
  });

  it("should display terminal output for successful commands", () => {
    const successfulToolCallState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: "ls -la" }),
        },
      },
      status: "done",
      parsedArgs: { command: "ls -la" },
      output: [
        {
          name: "端末",
          description: "Command executed successfully",
          content:
            "total 64\ndrwxr-xr-x  10 user  staff   320 Jan  1 12:00 .\ndrwxr-xr-x  20 user  staff   640 Jan  1 11:00 ..",
          icon: "terminal",
          hidden: false,
        },
      ],
    };

    render(
      <RunTerminalCommand
        command="ls -la"
        toolCallState={successfulToolCallState}
        toolCallId="test-id"
      />,
    );

    // Check that the terminal output is displayed
    const outputElement = screen.getByTestId("output");
    expect(outputElement.textContent).toContain("total 64");
    expect(outputElement.textContent).toContain("drwxr-xr-x");

    // Check that status is completed
    const statusElement = screen.getByTestId("status");
    expect(statusElement.textContent).toBe("completed");
  });

  it("should handle running status correctly", () => {
    const runningToolCallState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: "npm install" }),
        },
      },
      status: "calling",
      parsedArgs: { command: "npm install" },
      output: [],
    };

    render(
      <RunTerminalCommand
        command="npm install"
        toolCallState={runningToolCallState}
        toolCallId="test-id"
      />,
    );

    // Check that status is set to running
    const statusElement = screen.getByTestId("status");
    expect(statusElement.textContent).toBe("running");

    // Check that command is displayed
    const commandElement = screen.getByTestId("command");
    expect(commandElement.textContent).toBe("npm install");
  });

  it("should detect failed status from error state", () => {
    const failedToolCallState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: "invalid-command" }),
        },
      },
      status: "errored",
      parsedArgs: { command: "invalid-command" },
      output: [
        {
          name: "Tool Call Error",
          description: "Command Failed",
          content: "Command 'invalid-command' not found",
          icon: "problems",
          hidden: false,
        },
      ],
    };

    render(
      <RunTerminalCommand
        command="invalid-command"
        toolCallState={failedToolCallState}
        toolCallId="test-id"
      />,
    );

    // Check that error content is displayed
    const outputElement = screen.getByTestId("output");
    expect(outputElement.textContent).toContain(
      "Command 'invalid-command' not found",
    );

    // Check that status is failed
    const statusElement = screen.getByTestId("status");
    expect(statusElement.textContent).toBe("failed");
  });

  it("should handle empty output gracefully", () => {
    const emptyOutputState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: "echo" }),
        },
      },
      status: "done",
      parsedArgs: { command: "echo" },
      output: [],
    };

    render(
      <RunTerminalCommand
        command="echo"
        toolCallState={emptyOutputState}
        toolCallId="test-id"
      />,
    );

    // Should render with empty output
    const outputElement = screen.getByTestId("output");
    expect(outputElement.textContent).toBe("");

    // Status should still be completed
    const statusElement = screen.getByTestId("status");
    expect(statusElement.textContent).toBe("completed");
  });

  it("should prioritize first output item for errored status", () => {
    const multiOutputErrorState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: "sudo rm -rf /" }),
        },
      },
      status: "errored",
      parsedArgs: { command: "sudo rm -rf /" },
      output: [
        {
          name: "Security Policy Violation",
          description: "Dangerous Command Blocked",
          content: "This command is extremely dangerous and has been blocked.",
          icon: "problems",
          hidden: false,
        },
        {
          name: "端末",
          description: "Should not be shown",
          content: "This should not appear for errored status",
          icon: "terminal",
          hidden: false,
        },
      ],
    };

    render(
      <RunTerminalCommand
        command="sudo rm -rf /"
        toolCallState={multiOutputErrorState}
        toolCallId="test-id"
      />,
    );

    // Should show the security error, not the terminal output
    const outputElement = screen.getByTestId("output");
    expect(outputElement.textContent).toContain(
      "extremely dangerous and has been blocked",
    );
    expect(outputElement.textContent).not.toContain("This should not appear");

    // Status should be failed for errored state
    const statusElement = screen.getByTestId("status");
    expect(statusElement.textContent).toBe("failed");
  });

  const renderWithStatusMessage = (statusMessage: string) => {
    const toolCallState: ToolCallState = {
      toolCallId: "test-id",
      toolCall: {
        id: "test-id",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({ command: "npm run build" }),
        },
      },
      status: "done",
      parsedArgs: { command: "npm run build" },
      output: [
        {
          name: "端末",
          description: "端末コマンドの出力",
          content: "build output",
          status: statusMessage,
          icon: "terminal",
          hidden: false,
        },
      ],
    };
    render(
      <RunTerminalCommand
        command="npm run build"
        toolCallState={toolCallState}
        toolCallId="test-id"
      />,
    );
    return screen.getByTestId("status").textContent;
  };

  const statusCases: [string, string][] = [
    ["実行完了", "completed"],
    ["コマンドが終了コード1で失敗", "failed"],
    ["コマンドが10分でタイムアウトして停止", "failed"],
    ["コマンドが信号 SIGTERM で停止", "failed"],
    ["コマンドはバックグラウンドで実行中……", "background"],
  ];

  it.each(statusCases)(
    "maps the core status message %s to %s",
    (statusMessage, expected) => {
      expect(renderWithStatusMessage(statusMessage)).toBe(expected);
    },
  );

  const renderBackground = (content: string) => {
    const backgroundToolCallState: ToolCallState = {
      toolCallId: "call-bg-1",
      toolCall: {
        id: "call-bg-1",
        type: "function",
        function: {
          name: "runTerminalCommand",
          arguments: JSON.stringify({
            command: "sleep 10",
            waitForCompletion: false,
          }),
        },
      },
      status: "done",
      parsedArgs: { command: "sleep 10", waitForCompletion: false },
      resolvedOutput: [
        {
          name: "端末",
          description: "端末コマンド出力",
          content: "call-bg-1",
          status: "コマンドはバックグラウンドで実行中……",
          icon: "terminal",
          hidden: false,
        },
      ],
      output: [
        {
          name: "端末",
          description: "端末コマンド出力",
          content,
          status: "コマンドはバックグラウンドで実行中……",
          icon: "terminal",
          hidden: false,
        },
      ],
    };
    render(
      <RunTerminalCommand
        command="sleep 10"
        toolCallState={backgroundToolCallState}
        toolCallId="call-bg-1"
      />,
    );
    return {
      output: screen.getByTestId("output").textContent,
      status: screen.getByTestId("status").textContent,
    };
  };

  it("should not display the bare tool call ID in background state", () => {
    // resolve 結果（ID のみ）が output に書き戻された直後の状態
    const { output, status } = renderBackground("call-bg-1");
    expect(output).toBe("");
    expect(status).toBe("background");
  });

  it("should display real streamed output in background state", () => {
    const { output, status } = renderBackground("streamed output line");
    expect(output).toBe("streamed output line");
    expect(status).toBe("background");
  });
});
