import { Box } from "ink";
import { render } from "ink-testing-library";
import React from "react";
import { vi } from "vitest";

import { MemoizedMessage } from "./MemoizedMessage.js";
import { ToolArgsDetail } from "./ToolArgsDetail.js";
import { ToolPermissionRequest } from "./ToolPermissionRequest.js";
import { ToolPermissionSelector } from "./ToolPermissionSelector.js";
import { ToolPreview } from "./ToolPreview.js";

const FAKE = "fake-token-value-for-tests";

function frameOf(node: React.ReactElement): string {
  const { lastFrame, unmount } = render(node);
  const out = lastFrame() ?? "";
  unmount();
  return out;
}

const flat = (frame: string) => frame.replace(/\s+/g, "");

describe("ToolArgsDetail", () => {
  it("lists a long command in full, past the preview's 60 characters", () => {
    const tail = "THE-END-OF-THE-COMMAND";
    const command = `echo ${"x".repeat(120)} ${tail}`;
    const out = frameOf(<ToolArgsDetail toolArgs={{ command }} />);
    expect(out).toContain("command:");
    expect(flat(out)).toContain(tail);
  });

  it("hides a secret value but keeps the variable name", () => {
    const out = frameOf(
      <ToolArgsDetail toolArgs={{ command: `API_KEY=${FAKE} npm test` }} />,
    );
    expect(out).toContain("API_KEY=");
    expect(out).not.toContain(FAKE);
  });

  it("shows ordinary values under bare generic names", () => {
    const out = frameOf(
      <ToolArgsDetail
        toolArgs={{
          key: "prod/users",
          keys: ["ctrl", "c"],
          pwd: "/home/ada/project",
          session: "main",
          auth: "none",
          cookie: "consent",
        }}
      />,
    );
    for (const value of [
      "prod/users",
      "ctrl",
      "/home/ada/project",
      "main",
      "none",
      "consent",
    ]) {
      expect(out).toContain(value);
    }
    expect(out).not.toContain("masked");
  });

  it("hides a value under a secret-named key, whatever its shape", () => {
    const out = frameOf(
      <ToolArgsDetail toolArgs={{ password: "hunter2", note: "plain" }} />,
    );
    expect(out).toContain("password:");
    expect(out).not.toContain("hunter2");
    expect(out).toContain("plain");
  });

  it("says how long a very long value is instead of printing it", () => {
    const out = frameOf(
      <ToolArgsDetail toolArgs={{ contents: "y".repeat(5000) }} />,
    );
    expect(out).toContain("5000 characters");
  });

  it("shows nothing for a call with no arguments", () => {
    expect(frameOf(<ToolArgsDetail toolArgs={{}} />)).toBe("");
  });

  it("is part of the approval prompt", () => {
    const out = frameOf(
      <ToolPermissionSelector
        toolName="Fetch"
        toolArgs={{ url: "https://example.com/a/very/specific/path" }}
        requestId="r1"
        onResponse={() => {}}
      />,
    );
    expect(out).toContain("https://example.com/a/very/specific/path");
  });

  it("shows strings unquoted", () => {
    const out = frameOf(
      <ToolArgsDetail
        toolName="Fetch"
        toolArgs={{ url: "https://example.com/docs" }}
      />,
    );
    expect(out).toContain("url:");
    expect(out).toContain("https://example.com/docs");
    expect(out).not.toContain('"https://example.com/docs"');
  });

  it("shows cwd, background, and a command id on a terminal call", () => {
    const out = frameOf(
      <ToolArgsDetail
        toolName="Bash"
        toolArgs={{
          command: "npm run dev",
          cwd: "packages/cli",
          waitForCompletion: false,
          id: "cmd-3",
        }}
      />,
    );
    expect(out).toContain("command:");
    expect(out).toContain("npm run dev");
    expect(out).toContain("cwd:");
    expect(out).toContain("packages/cli");
    expect(out).toContain("background:");
    expect(out).toContain("yes");
    expect(out).toContain("id:");
    expect(out).toContain("cmd-3");
  });

  it("shows read_command_output id and poll arguments", () => {
    const out = frameOf(
      <ToolArgsDetail
        toolName="read_command_output"
        toolArgs={{
          id: "cmd-3",
          grep: "error",
          lines: 40,
          waitSeconds: 15,
        }}
      />,
    );
    expect(out).toContain("id:");
    expect(out).toContain("cmd-3");
    expect(out).toContain("grep:");
    expect(out).toContain("error");
    expect(out).toContain("lines:");
    expect(out).toContain("40");
    expect(out).toContain("waitSeconds:");
    expect(out).toContain("15");
  });

  it("shows stop_command id", () => {
    const out = frameOf(
      <ToolArgsDetail toolName="stop_command" toolArgs={{ id: "cmd-3" }} />,
    );
    expect(out).toContain("id:");
    expect(out).toContain("cmd-3");
  });

  it("wraps a long command inside a narrow box", () => {
    const tail = "NARROW-TAIL";
    const command = `echo ${"n".repeat(80)} ${tail}`;
    const { lastFrame, unmount } = render(
      <Box width={40}>
        <ToolArgsDetail toolName="Bash" toolArgs={{ command }} />
      </Box>,
    );
    const out = lastFrame() ?? "";
    unmount();
    expect(flat(out)).toContain(tail);
    for (const line of out.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(40);
    }
  });
});

describe("the permission prompt and the transcript show the command in full", () => {
  const tail = "FULL-COMMAND-TAIL";
  const command = `npm publish --registry https://example.com/${"p".repeat(70)}/${tail}`;

  it("the approval prompt keeps the end of a long command", () => {
    const out = frameOf(
      <ToolPermissionSelector
        toolName="Bash"
        toolArgs={{ command, cwd: "packages/cli", waitForCompletion: false }}
        requestId="r1"
        toolCallPreview={[
          {
            type: "text",
            content: `Will run: ${command.substring(0, 60)}...`,
          },
        ]}
        onResponse={() => {}}
      />,
    );
    expect(flat(out)).toContain(tail);
    expect(out).not.toContain(`${command.substring(0, 60)}...`);
    expect(out).toContain("packages/cli");
    expect(out).toContain("background");
  });

  it("the preview of a terminal call is the whole command", () => {
    const out = frameOf(
      <ToolPreview
        toolName="Bash"
        toolArgs={{ command }}
        toolCallPreview={[
          { type: "text", content: `Will run: ${command.substring(0, 60)}...` },
        ]}
      />,
    );
    expect(flat(out)).toContain(tail);
  });

  it("the y/n request shows the whole command", () => {
    const out = frameOf(
      <ToolPermissionRequest
        toolName="Bash"
        toolArgs={{ command }}
        requestId="r1"
        onResponse={() => {}}
      />,
    );
    expect(flat(out)).toContain(tail);
  });

  it("a Bash ask offers Continue, not Apply, and y runs the call", async () => {
    const onResponse = vi.fn();
    const { lastFrame, stdin, unmount } = render(
      <ToolPermissionSelector
        toolName="Bash"
        toolArgs={{ command: "npm test" }}
        requestId="r-bash"
        onResponse={onResponse}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("npm test");
    expect(frame).toContain("Continue");
    expect(frame).not.toMatch(/\bApply\b/);
    stdin.write("y");
    await new Promise((r) => setTimeout(r, 20));
    expect(onResponse).toHaveBeenCalledWith("r-bash", true, false, false);
    unmount();
  });

  it("the transcript keeps the end of a long command", () => {
    const out = frameOf(
      <MemoizedMessage
        index={0}
        item={{
          message: { role: "assistant", content: "" },
          contextItems: [],
          toolCallStates: [
            {
              toolCallId: "call-1",
              toolCall: {
                id: "call-1",
                type: "function",
                function: {
                  name: "Bash",
                  arguments: JSON.stringify({ command }),
                },
              },
              status: "done",
              parsedArgs: { command, cwd: "packages/cli" },
              output: [
                {
                  name: "Bash",
                  content: "ok",
                  description: "result",
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(flat(out)).toContain(tail);
    expect(out).toContain("cwd:");
    expect(out).toContain("packages/cli");
    expect(out).not.toMatch(/\bApply\b/);
  });
});

describe("ToolArgsDetail: secrets under common names", () => {
  it("hides them, whatever their type or depth", () => {
    const out = frameOf(
      <ToolArgsDetail
        toolArgs={{
          headers: { Authorization: "Bearer zq7opaqueTok3n" },
          clientSecret: "zq7client",
          password: 90817263,
          credentials: { value: "zq7child" },
          tokenCount: 12,
        }}
      />,
    );
    expect(out).not.toContain("zq7");
    expect(out).not.toContain("90817263");
    expect(out).toContain("Authorization");
    expect(out).toContain("12");
  });
});
