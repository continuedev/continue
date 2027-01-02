import { screen, waitFor } from "@testing-library/react";
import { ToolCallState } from "core";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { renderWithProviders } from "../../util/test/render";
import { UnifiedTerminalCommand } from "./UnifiedTerminal";

const MOCK_COMMAND = "npm test";
const MOCK_OUTPUT = `Running tests...
✓ Test 1 passed
✓ Test 2 passed
✗ Test 3 failed
  Error: Expected true but got false

Test Results:
  2 passed, 1 failed
  Total: 3 tests`;

const LONG_OUTPUT = Array.from({ length: 25 }, (_, i) => `Line ${i + 1}`).join(
  "\n",
);
const MOCK_TOOL_CALL_ID = "terminal-call-123";

const MOCK_ANSI_OUTPUT = `\u001b[32m✓\u001b[0m Test passed
\u001b[31m✗\u001b[0m Test failed
\u001b[1mBold text\u001b[0m
\u001b[4mUnderlined text\u001b[0m`;

const MOCK_OUTPUT_WITH_LINKS = `Build successful!
Visit https://example.com for more info
Check www.github.com/user/repo
Error logs at file:///tmp/error.log
Available on: http://192.168.137.1:8081`;

// Mock the redux hooks
const mockDispatch = vi.fn();
const mockSelector = vi.fn();
vi.mock("../../redux/hooks", () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: () => mockSelector,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("UnifiedTerminalCommand", () => {
  test("renders basic terminal command without output", async () => {
    const { user } = await renderWithProviders(
      <UnifiedTerminalCommand command={MOCK_COMMAND} status="completed" />,
    );

    // Should show the command
    expect(screen.getByTestId("terminal-command").textContent).toContain(
      MOCK_COMMAND,
    );

    // Should show terminal header
    expect(screen.getByText("Terminal")).toBeInTheDocument();

    // Should show completed status icon (green dot)
    const terminalContainer = screen.getByTestId("terminal-container");
    expect(terminalContainer).toBeInTheDocument();
  });

  test("renders terminal command with output", async () => {
    const { container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="completed"
      />,
    );

    // Should show the command and output
    expect(screen.getByTestId("terminal-command").textContent).toContain(
      MOCK_COMMAND,
    );

    // Check that the output content exists in the container
    expect(container.textContent).toMatch(/Test 1 passed/);
    expect(container.textContent).toMatch(/Test 3 failed/);
  });

  test("shows running state with blinking cursor", async () => {
    const mockToolCallState: ToolCallState = {
      status: "calling",
      toolCallId: MOCK_TOOL_CALL_ID,
      toolCall: {
        id: MOCK_TOOL_CALL_ID,
        type: "function",
        function: {
          name: "terminal",
          arguments: "{}",
        },
      },
      parsedArgs: {},
    };

    const { user } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="running"
        toolCallState={mockToolCallState}
        toolCallId={MOCK_TOOL_CALL_ID}
      />,
    );

    // Should show running status
    expect(screen.getByText("Running")).toBeInTheDocument();

    // Should show move to background link
    expect(screen.getByText("Move to background")).toBeInTheDocument();
  });

  test("can expand and collapse terminal", async () => {
    const { user, container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="completed"
      />,
    );

    // Should initially be expanded and show output
    expect(container.textContent).toMatch(/Test 1 passed/);

    // Find and click the collapse chevron (SVG icon)
    const chevron = container.querySelector(
      'svg[class*="cursor-pointer"], .cursor-pointer svg',
    );
    expect(chevron).toBeInTheDocument();

    if (chevron) {
      await user.click(chevron);

      // After collapsing, output should not be visible, and the command stays in the header
      await waitFor(() => {
        expect(container.textContent).not.toMatch(/Test 1 passed/);
      });
      expect(screen.getByTestId("terminal-command-header").textContent).toBe(
        MOCK_COMMAND,
      );
    }
  });

  test("shows collapsible output for long content", async () => {
    const { user, container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={LONG_OUTPUT}
        status="completed"
        displayLines={15}
      />,
    );

    // Should show the "+X more lines" indicator
    expect(screen.getByText(/\+\d+ more lines/)).toBeInTheDocument();

    // Should initially show only some of the last lines
    expect(container.textContent).toMatch(/Line 25/);

    // Click to expand using the "+X more lines" button
    const expandButton = screen.getByText(/\+\d+ more lines/);
    await user.click(expandButton);

    // Should now show all lines
    await waitFor(() => {
      expect(container.textContent).toMatch(/Line 1/);
    });

    // Should show collapse option
    expect(screen.getByText(/Collapse/)).toBeInTheDocument();
  });

  test("renders ANSI colors and formatting", async () => {
    const { container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_ANSI_OUTPUT}
        status="completed"
      />,
    );

    // Should render ANSI content (check the container text since ANSI splits across elements)
    expect(container.textContent).toMatch(/Test passed/);
    expect(container.textContent).toMatch(/Test failed/);
    expect(container.textContent).toMatch(/Bold text/);
    expect(container.textContent).toMatch(/Underlined text/);

    // Verify ANSI processing created span elements within the code block
    // The AnsiRenderer creates spans for each ANSI segment
    const codeElement = container.querySelector("code");
    expect(codeElement).toBeInTheDocument();

    // Count all spans inside the code element (ANSI creates multiple spans)
    const spans = codeElement?.querySelectorAll("span");
    expect(spans?.length).toBeGreaterThan(0);
  });

  test("handles links in output", async () => {
    const { container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT_WITH_LINKS}
        status="completed"
      />,
    );

    // Should contain the link text in the output
    expect(container.textContent).toMatch(/https:\/\/example\.com/);
    expect(container.textContent).toMatch(/www\.github\.com/);
    expect(container.textContent).toMatch(/http:\/\/192\.168\.137\.1:8081/);

    // Verify rendered links have correct hrefs including port
    const links = container.querySelectorAll("a");
    const hrefs = Array.from(links).map((a) => a.getAttribute("href"));
    expect(hrefs).toContainEqual("https://example.com");
    expect(hrefs).toContainEqual(expect.stringContaining("192.168.137.1:8081"));
  });

  test("shows copy and run in terminal buttons when not running", async () => {
    const { container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="completed"
      />,
    );

    // Look for toolbar elements - they may be hidden by responsive classes but exist in DOM
    const toolbarArea = container.querySelector('[class*="gap-2.5"]');
    expect(toolbarArea).toBeInTheDocument();

    // Should contain SVG icons for copy/run operations
    const svgIcons = container.querySelectorAll("svg");
    expect(svgIcons.length).toBeGreaterThan(0);

    // Should show "Run" text (may be hidden on small screens)
    expect(container.textContent).toMatch(/Run/);
  });

  test("handles move to background action", async () => {
    const mockToolCallState: ToolCallState = {
      status: "calling",
      toolCallId: MOCK_TOOL_CALL_ID,
      toolCall: {
        id: MOCK_TOOL_CALL_ID,
        type: "function",
        function: {
          name: "terminal",
          arguments: "{}",
        },
      },
      parsedArgs: {},
    };

    const { user } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="running"
        toolCallState={mockToolCallState}
        toolCallId={MOCK_TOOL_CALL_ID}
      />,
    );

    // Find and click move to background link
    const moveToBackgroundLink = screen.getByText("Move to background");
    await user.click(moveToBackgroundLink);

    // Should dispatch the move to background action
    expect(mockDispatch).toHaveBeenCalled();
  });

  test("shows Stop after the command is moved to background", async () => {
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responses["process/isBackgrounded"] = true;
    await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="background"
        statusMessage="Command moved to background"
        toolCallId={MOCK_TOOL_CALL_ID}
        toolCallState={{
          status: "done",
          toolCallId: MOCK_TOOL_CALL_ID,
          toolCall: {
            id: MOCK_TOOL_CALL_ID,
            type: "function",
            function: {
              name: "terminal",
              arguments: "{}",
            },
          },
          parsedArgs: {},
        }}
      />,
      { mockIdeMessenger: ideMessenger },
    );

    const stop = await screen.findByTestId("terminal-stop-background");
    expect(stop).toBeInTheDocument();
    expect(stop.tagName).toBe("BUTTON");
    expect(stop.textContent).toBe("Stop");
    expect(screen.queryByText("Move to background")).not.toBeInTheDocument();
  });

  test("hides Stop after the backgrounded process has exited", async () => {
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responses["process/isBackgrounded"] = false;
    await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="background"
        statusMessage="Command is running in the background..."
        toolCallId={MOCK_TOOL_CALL_ID}
        toolCallState={{
          status: "done",
          toolCallId: MOCK_TOOL_CALL_ID,
          toolCall: {
            id: MOCK_TOOL_CALL_ID,
            type: "function",
            function: {
              name: "terminal",
              arguments: "{}",
            },
          },
          parsedArgs: {},
          output: [
            {
              name: "Terminal",
              description: "Terminal command output",
              content: MOCK_OUTPUT,
              status: "Command is running in the background...",
            },
          ],
        }}
      />,
      { mockIdeMessenger: ideMessenger },
    );

    await waitFor(() =>
      expect(
        screen.queryByTestId("terminal-stop-background"),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByText("Command finished")).toBeInTheDocument(),
    );
    expect(
      screen.queryByText("Command is running in the background..."),
    ).not.toBeInTheDocument();
  });

  test("hides Stop when the poll fails and the tool result already says the command finished", async () => {
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["process/isBackgrounded"] = async () => {
      throw new Error("host did not answer");
    };
    await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="background"
        statusMessage="Command moved to background"
        toolCallId={MOCK_TOOL_CALL_ID}
        toolCallState={{
          status: "done",
          toolCallId: MOCK_TOOL_CALL_ID,
          toolCall: {
            id: MOCK_TOOL_CALL_ID,
            type: "function",
            function: {
              name: "terminal",
              arguments: "{}",
            },
          },
          parsedArgs: {},
          output: [
            {
              name: "Terminal",
              description: "Terminal command output",
              content: MOCK_OUTPUT,
              status: "Command completed",
            },
          ],
        }}
      />,
      { mockIdeMessenger: ideMessenger },
    );

    await waitFor(() =>
      expect(
        screen.queryByTestId("terminal-stop-background"),
      ).not.toBeInTheDocument(),
    );
  });

  test("Stop on a backgrounded command kills the process", async () => {
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responses["process/isBackgrounded"] = true;
    const { user } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={MOCK_OUTPUT}
        status="background"
        statusMessage="Command moved to background"
        toolCallId={MOCK_TOOL_CALL_ID}
        toolCallState={{
          status: "done",
          toolCallId: MOCK_TOOL_CALL_ID,
          toolCall: {
            id: MOCK_TOOL_CALL_ID,
            type: "function",
            function: {
              name: "terminal",
              arguments: "{}",
            },
          },
          parsedArgs: {},
          output: [
            {
              name: "Terminal",
              description: "Terminal command output",
              content: MOCK_OUTPUT,
              status: "Command moved to background",
            },
          ],
        }}
      />,
      { mockIdeMessenger: ideMessenger },
    );

    const request = vi.spyOn(ideMessenger, "request");
    await user.click(screen.getByTestId("terminal-stop-background"));
    expect(request).toHaveBeenCalledWith("process/killTerminalProcess", {
      toolCallId: MOCK_TOOL_CALL_ID,
    });
    expect(mockDispatch).toHaveBeenCalled();
    expect(
      screen.queryByTestId("terminal-stop-background"),
    ).not.toBeInTheDocument();
  });

  test("shows different status types correctly", async () => {
    // Test completed status
    const { rerender, container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="completed"
        statusMessage="Command completed successfully"
      />,
    );

    expect(container.textContent).toMatch(/Command completed successfully/);

    // Test failed status
    rerender(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="failed"
        statusMessage="Command failed with exit code 1"
      />,
    );

    expect(container.textContent).toMatch(/Command failed with exit code 1/);

    // Test background status
    rerender(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="background"
        statusMessage="Command moved to background"
      />,
    );

    expect(container.textContent).toMatch(/Command moved to background/);
  });

  test("shows the folder and background flag, and not the command id", async () => {
    await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="completed"
        cwd="packages/gui"
        background
        commandOutput={{
          id: "cmd-3",
          bytes: 12,
          lines: 1,
          bytesPerSecond: 0,
        }}
      />,
    );
    const meta = screen.getByTestId("terminal-command-meta");
    expect(meta.textContent).not.toContain("Command id:");
    expect(meta.textContent).not.toContain("cmd-3");
    expect(meta.textContent).toContain("Working directory:");
    expect(meta.textContent).toContain("packages/gui");
    expect(meta.textContent).toContain("Runs:");
    expect(meta.textContent).toContain("in the background");
  });

  test("keeps a long command whole and wrapped, including &&, |, and newlines", async () => {
    const command =
      "git log --oneline -n 20 && npm test | tee out.txt\necho done";
    await renderWithProviders(
      <UnifiedTerminalCommand command={command} status="completed" />,
    );
    const body = screen.getByTestId("terminal-command");
    expect(body.textContent).toContain(command);
    expect(body.className).toContain("whitespace-pre-wrap");
    expect(body.className).not.toContain("truncate");
  });

  test("collapsed header keeps the command and the labeled folder", async () => {
    const command = "npm test && npm run lint";
    const { user, container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={command}
        output={MOCK_OUTPUT}
        status="completed"
        cwd="packages/gui"
      />,
    );
    const chevron = container.querySelector(
      'svg[class*="cursor-pointer"], .cursor-pointer svg',
    );
    expect(chevron).toBeInTheDocument();
    if (chevron) {
      await user.click(chevron);
      await waitFor(() => {
        expect(container.textContent).not.toMatch(/Test 1 passed/);
      });
      const header = screen.getByTestId("terminal-command-header");
      expect(header.textContent).toBe(command);
      expect(header.className).not.toContain("truncate");
      expect(screen.getByTestId("terminal-command-meta").textContent).toContain(
        "Working directory:",
      );
    }
  });

  test("handles empty output gracefully", async () => {
    const { container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output=""
        status="completed"
      />,
    );

    // Should show command but no output section
    expect(screen.getByTestId("terminal-command").textContent).toContain(
      MOCK_COMMAND,
    );

    // Should not show any output content
    const outputElements = container.querySelectorAll(
      "pre code > div:not(:first-child)",
    );
    expect(outputElements.length).toBe(0);
  });

  test("processes terminal content correctly for line limiting", async () => {
    const { container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={LONG_OUTPUT}
        status="completed"
        displayLines={10}
      />,
    );

    // Should show correct number of hidden lines
    expect(screen.getByText(/\+15 more lines/)).toBeInTheDocument();

    // Should show the last lines
    expect(container.textContent).toMatch(/Line 25/);

    // Should not initially show the first lines (Line 1-15 should be hidden)
    // The component shows last 10 lines (16-25) with a +15 more lines indicator
    expect(container.textContent).toMatch(/Line 16/);
  });

  test("clicking on collapsible output toggles expansion", async () => {
    const { user, container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        output={LONG_OUTPUT}
        status="completed"
        displayLines={10}
      />,
    );

    // Click on the "+15 more lines" button to expand
    const expandButton = screen.getByText(/\+15 more lines/);
    await user.click(expandButton);

    // Should expand and show all content
    await waitFor(() => {
      expect(container.textContent).toMatch(/Line 1/);
    });

    // Should show collapse option after expansion
    expect(screen.getByText(/Collapse/)).toBeInTheDocument();
  });

  test("a non-zero exit is a warning and a timeout is an error", async () => {
    const { rerender, container } = await renderWithProviders(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="completed"
        statusMessage="Command failed with exit code 1"
      />,
    );
    expect(container.querySelector(".bg-warning")).not.toBeNull();
    expect(container.querySelector(".bg-error")).toBeNull();

    rerender(
      <UnifiedTerminalCommand
        command={MOCK_COMMAND}
        status="completed"
        statusMessage="Command timed out"
      />,
    );
    expect(container.querySelector(".bg-error")).not.toBeNull();
    expect(container.querySelector(".bg-warning")).toBeNull();
  });
});
