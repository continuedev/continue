import { describe, expect, it } from "vitest";
import {
  commandLabelForId,
  commandProgramName,
  commandTextForId,
} from "./commandDisplayName";

describe("commandProgramName", () => {
  it("names the program, not the arguments", () => {
    expect(commandProgramName("npm test")).toBe("npm");
    expect(commandProgramName("git status --short")).toBe("git");
    expect(commandProgramName("python -m pytest")).toBe("python");
  });

  it("skips assignments, a path, and a wrapper", () => {
    expect(commandProgramName("FOO=1 npm run dev")).toBe("npm");
    expect(commandProgramName("npx vitest run")).toBe("vitest");
    expect(
      commandProgramName(String.raw`"C:\Program Files\Git\cmd\git.exe" status`),
    ).toBe("git");
  });
});

describe("commandTextForId", () => {
  const history = [
    {
      message: { role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "call_1",
          status: "done",
          parsedArgs: { command: "npm test" },
          toolCall: {
            id: "call_1",
            type: "function",
            function: {
              name: "run_terminal_command",
              arguments: '{"command":"npm test"}',
            },
          },
          output: [
            {
              name: "Terminal",
              description: "",
              content: "",
              commandOutput: { id: "cmd-3" },
            },
          ],
        },
      ],
    },
  ] as never;

  it("finds the command the id belongs to", () => {
    expect(commandTextForId("cmd-3", history)).toBe("npm test");
    expect(commandLabelForId("cmd-3", history)).toBe("npm");
  });

  it("uses the newest terminal command when the call names no id", () => {
    expect(commandTextForId(undefined, history)).toBe("npm test");
    expect(commandLabelForId(undefined, history)).toBe("npm");
  });

  it("uses the commands list when history has not stored the id yet", () => {
    expect(
      commandLabelForId(
        "cmd-9",
        [],
        [
          {
            id: "cmd-9",
            toolCallId: "call_9",
            command: "tsc --watch",
            state: "running",
            startedAt: 1,
            lastLine: "",
            background: true,
            untold: false,
          },
        ],
      ),
    ).toBe("tsc");
  });
});
