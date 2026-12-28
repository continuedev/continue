import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createUITestContext } from "../../test-helpers/ui-test-context.js";
import { ActivityStore } from "../activityStore.js";
import { AppRoot } from "../AppRoot.js";

// Mock the useChat hook to control state
const mockUseChat = vi.fn();

vi.mock("../hooks/useChat.js", () => ({
  useChat: () => mockUseChat(),
}));

describe("TUIChat - ActionStatus", () => {
  let context: any;

  beforeEach(() => {
    context = createUITestContext({
      allServicesReady: true,
      serviceState: "ready",
    });

    // Default mock return value
    mockUseChat.mockReturnValue({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: false,
      responseStartTime: null,
      isCompacting: false,
      compactionStartTime: null,
      inputMode: true,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });
  });

  afterEach(() => {
    context.cleanup();
    vi.clearAllMocks();
  });

  it("shows only response status when waiting for response", () => {
    const responseStartTime = Date.now();

    mockUseChat.mockReturnValue({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: true,
      responseStartTime,
      isCompacting: false,
      compactionStartTime: null,
      inputMode: false,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    const { lastFrame, unmount } = render(React.createElement(AppRoot, {}));

    try {
      const frame = lastFrame();
      expect(frame).toBeDefined();

      // Should show spinner/response indicator but not compaction message
      expect(frame).toContain("esc to interrupt");
      expect(frame).not.toContain("Compacting history");
    } finally {
      unmount();
    }
  });

  it("says the reply is being read while it is held for tool call recovery, and only then", () => {
    const waiting = (isReadingReply: boolean) => ({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: true,
      isReadingReply,
      responseStartTime: Date.now(),
      isCompacting: false,
      compactionStartTime: null,
      inputMode: false,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    mockUseChat.mockReturnValue(waiting(true));
    const held = render(React.createElement(AppRoot, {}));
    try {
      expect(held.lastFrame()).toContain(
        "Checking the reply for a tool request",
      );
    } finally {
      held.unmount();
    }

    mockUseChat.mockReturnValue(waiting(false));
    const done = render(React.createElement(AppRoot, {}));
    try {
      expect(done.lastFrame()).toContain("esc to interrupt");
      expect(done.lastFrame()).not.toContain(
        "Checking the reply for a tool request",
      );
    } finally {
      done.unmount();
    }
  });

  it("names a running tool once: the spinner row says a tool runs, the row below says which", () => {
    mockUseChat.mockReturnValue({
      chatHistory: [
        { message: { role: "user", content: "read it" }, contextItems: [] },
        {
          message: { role: "assistant", content: "" },
          contextItems: [],
          toolCallStates: [
            {
              toolCallId: "call_1",
              toolCall: {
                id: "call_1",
                type: "function",
                function: {
                  name: "lookup_issue",
                  arguments: '{"id":"7"}',
                },
              },
              status: "calling",
              parsedArgs: { id: "7" },
              startedAt: Date.now(),
            },
          ],
        },
      ],
      setChatHistory: vi.fn(),
      isWaitingForResponse: true,
      responseStartTime: Date.now(),
      isCompacting: false,
      compactionStartTime: null,
      inputMode: false,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    const { lastFrame, unmount } = render(React.createElement(AppRoot, {}));

    try {
      const rows = (lastFrame() ?? "").split("\n");
      const spinner = rows.filter((row) => row.includes("esc to interrupt"));
      expect(spinner).toHaveLength(1);
      expect(spinner[0]).toContain("Running a tool (");
      expect(spinner[0]).not.toContain("lookup_issue");
      // The row below (CurrentActionLine) is the one that names it
      const named = rows.filter(
        (row) => row.includes("lookup_issue") && /running/i.test(row),
      );
      expect(named).toHaveLength(1);
      expect(named[0]).not.toContain("esc to interrupt");
    } finally {
      unmount();
    }
  });

  it("keeps the plain row with the turn timer in remote mode, where the activity store never moves", () => {
    // The store as a remote session leaves it: "between" since the mount
    const mounted = Date.now() - 10 * 60_000;
    mockUseChat.mockReturnValue({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: true,
      responseStartTime: Date.now(),
      activity: new ActivityStore(mounted),
      isCompacting: false,
      compactionStartTime: null,
      inputMode: false,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    const local = render(React.createElement(AppRoot, {}));
    try {
      expect(local.lastFrame()).toContain("Finishing the reply");
    } finally {
      local.unmount();
    }

    const remote = render(
      React.createElement(AppRoot, { remoteUrl: "http://localhost:1" }),
    );
    try {
      const rows = (remote.lastFrame() ?? "").split("\n");
      const spinner = rows.filter((row) => row.includes("esc to interrupt"));
      expect(spinner).toHaveLength(1);
      expect(spinner[0]).toMatch(/\(\s*0s\s*• esc to interrupt/);
      expect(spinner[0]).not.toContain("Finishing the reply");
      expect(spinner[0]).not.toContain("10 min");
      expect(spinner[0]).not.toContain("no data for");
    } finally {
      remote.unmount();
    }
  });

  it("shows only compaction status when compacting", () => {
    const compactionStartTime = Date.now();

    mockUseChat.mockReturnValue({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: false,
      responseStartTime: null,
      isCompacting: true,
      compactionStartTime,
      inputMode: true,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    const { lastFrame, unmount } = render(React.createElement(AppRoot, {}));

    try {
      const frame = lastFrame();
      expect(frame).toBeDefined();

      // Should show compaction message but not spinner
      expect(frame).toContain("Compacting history");
      expect(frame).toContain("esc to interrupt");
    } finally {
      unmount();
    }
  });

  it("shows neither status when both states are false", () => {
    mockUseChat.mockReturnValue({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: false,
      responseStartTime: null,
      isCompacting: false,
      compactionStartTime: null,
      inputMode: true,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    const { lastFrame, unmount } = render(React.createElement(AppRoot, {}));

    try {
      const frame = lastFrame();
      expect(frame).toBeDefined();

      // Should not show any status messages
      expect(frame).not.toContain("Compacting history");
      // The basic UI should still be there
      expect(frame).toContain("Ask anything");
    } finally {
      unmount();
    }
  });

  it("handles state transitions correctly", () => {
    const { lastFrame, rerender, unmount } = render(
      React.createElement(AppRoot, {}),
    );

    // Start with compaction
    const compactionStartTime = Date.now();
    mockUseChat.mockReturnValue({
      chatHistory: [],
      setChatHistory: vi.fn(),
      isWaitingForResponse: false,
      responseStartTime: null,
      isCompacting: true,
      compactionStartTime,
      inputMode: true,
      attachedFiles: [],
      activePermissionRequest: null,
      wasInterrupted: false,
      handleUserMessage: vi.fn(),
      handleInterrupt: vi.fn(),
      handleFileAttached: vi.fn(),
      resetChatHistory: vi.fn(),
      handleToolPermissionResponse: vi.fn(),
    });

    try {
      rerender(React.createElement(AppRoot, {}));

      let frame = lastFrame();
      expect(frame).toContain("Compacting history");
      expect(frame).not.toContain("⠀⠁⠃⠇⠏⠟⠿⣿"); // No spinner chars when only compacting

      // Transition to response waiting
      const responseStartTime = Date.now();
      mockUseChat.mockReturnValue({
        chatHistory: [],
        setChatHistory: vi.fn(),
        isWaitingForResponse: true,
        responseStartTime,
        isCompacting: false,
        compactionStartTime: null,
        inputMode: false,
        attachedFiles: [],
        activePermissionRequest: null,
        wasInterrupted: false,
        handleUserMessage: vi.fn(),
        handleInterrupt: vi.fn(),
        handleFileAttached: vi.fn(),
        resetChatHistory: vi.fn(),
        handleToolPermissionResponse: vi.fn(),
      });

      rerender(React.createElement(AppRoot, {}));

      frame = lastFrame();
      expect(frame).not.toContain("Compacting history");
      expect(frame).toContain("esc to interrupt");
    } finally {
      unmount();
    }
  });
});
