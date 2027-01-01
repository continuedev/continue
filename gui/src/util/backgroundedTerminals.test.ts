import { ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { describe, expect, it } from "vitest";
import {
  backgroundedDisplayStatus,
  commandResultFinished,
  keepStopWhenPollFails,
  wasMovedToBackground,
} from "./backgroundedTerminals";

function terminalCall(
  status: string,
  callStatus: ToolCallState["status"] = "done",
): ToolCallState {
  return {
    toolCallId: "t1",
    status: callStatus,
    parsedArgs: {},
    toolCall: {
      id: "t1",
      type: "function",
      function: {
        name: BuiltInToolNames.RunTerminalCommand,
        arguments: "{}",
      },
    },
    output: [
      {
        name: "Terminal",
        description: "Terminal command output",
        content: "",
        status,
      },
    ],
  };
}

describe("backgrounded terminal status", () => {
  it("treats a moved or started-in-background command as backgrounded", () => {
    expect(
      wasMovedToBackground(terminalCall("Command moved to background")),
    ).toBe(true);
    expect(
      wasMovedToBackground(
        terminalCall("Command is running in the background..."),
      ),
    ).toBe(true);
  });

  it("does not treat a finished result as still backgrounded", () => {
    expect(wasMovedToBackground(terminalCall("Command completed"))).toBe(false);
    expect(commandResultFinished(terminalCall("Command completed"))).toBe(true);
    expect(
      commandResultFinished(terminalCall("Command failed with exit code 1")),
    ).toBe(true);
    expect(commandResultFinished(terminalCall("Command stopped"))).toBe(true);
    expect(
      commandResultFinished(
        terminalCall("Command is running in the background..."),
      ),
    ).toBe(false);
  });

  it("shows a finished status after the backgrounded process is no longer live", () => {
    expect(
      backgroundedDisplayStatus(
        "Command is running in the background...",
        true,
      ),
    ).toBe("Command is running in the background...");
    expect(
      backgroundedDisplayStatus(
        "Command is running in the background...",
        false,
      ),
    ).toBe("Command finished");
    expect(
      backgroundedDisplayStatus("Command moved to background", false),
    ).toBe("Command finished");
    expect(backgroundedDisplayStatus("Command stopped", false)).toBe(
      "Command stopped",
    );
    expect(backgroundedDisplayStatus("Command completed", false)).toBe(
      "Command completed",
    );
  });

  it("does not keep Stop after a failed poll when the result already finished", () => {
    expect(keepStopWhenPollFails(terminalCall("Command completed"))).toBe(
      false,
    );
    expect(
      keepStopWhenPollFails(
        terminalCall("Command is running in the background..."),
      ),
    ).toBe(true);
  });
});
