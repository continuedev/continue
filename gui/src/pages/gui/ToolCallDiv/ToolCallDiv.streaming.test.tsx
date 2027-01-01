import { act, screen } from "@testing-library/react";
import { ToolCallState } from "core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../../util/test/render";
import { STREAMING_CARD_UPDATE_MS, ToolCallDiv } from "./index";

// Counts how often the file's contents are drawn, and with what
const drawn: string[] = [];
vi.mock("./CreateFile", () => ({
  CreateFile: (props: any) => {
    drawn.push(props.fileContents);
    return <pre data-testid="file">{props.fileContents}</pre>;
  },
}));

function createFile(
  contents: string,
  status: ToolCallState["status"] = "generating",
  close = false,
): ToolCallState {
  const args = { filepath: "src/foo.ts", contents };
  const raw = JSON.stringify(args);
  return {
    toolCallId: "c1",
    status,
    toolCall: {
      id: "c1",
      type: "function",
      function: {
        name: "create_new_file",
        // Cut before the closing quote and brace while it streams
        arguments: close ? raw : raw.slice(0, -2),
      },
    },
    parsedArgs: args,
  };
}

describe("ToolCallDiv while a call streams", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    drawn.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("shows the target and the lines so far, and redraws the contents a few times a second, not per delta", async () => {
    const lines = (n: number) =>
      Array.from({ length: n }, (_, i) => `l${i}`).join("\n");
    const { rerender } = await renderWithProviders(
      <ToolCallDiv toolCallStates={[createFile(lines(1))]} historyIndex={1} />,
    );
    expect(screen.getByTestId("tool-call-progress").textContent).toBe(
      "Arguments so far: src/foo.ts, 2 characters",
    );
    const before = drawn.length;

    // Twenty deltas inside one update window
    for (let n = 2; n <= 21; n++) {
      await act(async () => {
        rerender(
          <ToolCallDiv
            toolCallStates={[createFile(lines(n))]}
            historyIndex={1}
          />,
        );
      });
    }
    expect(drawn.length - before).toBeLessThanOrEqual(1);
    await act(async () => {
      vi.advanceTimersByTime(STREAMING_CARD_UPDATE_MS);
    });
    expect(screen.getByTestId("tool-call-progress").textContent).toBe(
      "Arguments so far: src/foo.ts, 21 lines",
    );
    expect(drawn.length - before).toBeLessThanOrEqual(2);

    // Once written, the final arguments show at once and the line goes
    await act(async () => {
      rerender(
        <ToolCallDiv
          toolCallStates={[createFile(lines(30), "generated", true)]}
          historyIndex={1}
        />,
      );
    });
    expect(screen.queryByTestId("tool-call-progress")).toBeNull();
    expect(drawn.at(-1)).toBe(lines(30));
    // The file card already draws the contents; leftover args must not dump them
    expect(
      screen.queryByTestId("tool-arg-summary")?.textContent ?? "",
    ).not.toContain("l29");
  });

  it("shows a generic call's arguments once they are complete", async () => {
    const args = { query: "login bug", repo: "acme/app" };
    const streaming: ToolCallState = {
      toolCallId: "m1",
      status: "generating",
      parsedArgs: args,
      toolCall: {
        id: "m1",
        type: "function",
        function: {
          name: "mcp_github_search_issues",
          arguments: JSON.stringify(args).slice(0, -1),
        },
      },
    };
    const { rerender } = await renderWithProviders(
      <ToolCallDiv toolCallStates={[streaming]} historyIndex={1} />,
    );
    expect(screen.queryByTestId("tool-arg-summary")).toBeNull();

    await act(async () => {
      rerender(
        <ToolCallDiv
          toolCallStates={[
            {
              ...streaming,
              status: "generated",
              toolCall: {
                ...streaming.toolCall,
                function: {
                  name: "mcp_github_search_issues",
                  arguments: JSON.stringify(args),
                },
              },
            },
          ]}
          historyIndex={1}
        />,
      );
    });
    expect(screen.queryByTestId("tool-call-progress")).toBeNull();
    const summary = screen.getByTestId("tool-arg-summary");
    expect(summary.textContent).toContain("query:");
    expect(summary.textContent).toContain("login bug");
    expect(summary.textContent).toContain("repo:");
    expect(summary.textContent).toContain("acme/app");
  });

  it("names a streaming terminal call as a command, not only as arguments", async () => {
    const command = "npm test && npm run lint";
    const raw = JSON.stringify({ command });
    const streaming: ToolCallState = {
      toolCallId: "t1",
      status: "generating",
      toolCall: {
        id: "t1",
        type: "function",
        function: {
          name: "run_terminal_command",
          arguments: raw,
        },
      },
      parsedArgs: { command },
    };
    await renderWithProviders(
      <ToolCallDiv toolCallStates={[streaming]} historyIndex={1} />,
    );
    const line = screen.getByTestId("tool-call-progress").textContent ?? "";
    expect(line).toMatch(/^Command (so far|complete):/);
    expect(line).toContain("npm test");
    expect(line).not.toMatch(/^Arguments so far/);
  });

  it("shows how long a running call has run, ticking each second", async () => {
    const running: ToolCallState = {
      ...createFile("x", "calling", true),
      startedAt: Date.now(),
    };
    await renderWithProviders(
      <ToolCallDiv toolCallStates={[running]} historyIndex={1} />,
    );
    expect(screen.queryByTestId("tool-call-running-time")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(42_000);
    });
    expect(screen.getByTestId("tool-call-running-time").textContent).toBe(
      "42 s",
    );
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("tool-call-running-time").textContent).toBe(
      "43 s",
    );
  });
});
