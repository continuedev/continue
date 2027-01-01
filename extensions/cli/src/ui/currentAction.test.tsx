import type { ChatHistoryItem, ToolStatus } from "core/index.js";
import { Box, Text } from "ink";
import { render } from "ink-testing-library";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CurrentActionLine } from "./components/CurrentActionLine.js";
import { currentActionText, primaryAction } from "./currentAction.js";
import { toolArgumentLines } from "./toolArgumentsExpand.js";

const state = (
  id: string,
  name: string,
  args: Record<string, unknown>,
  status: ToolStatus,
) => ({
  toolCallId: id,
  status,
  toolCall: {
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  },
  parsedArgs: args,
});

const history = (...calls: ReturnType<typeof state>[]) =>
  [
    { message: { role: "user", content: "go" }, contextItems: [] },
    {
      message: { role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: calls,
    },
  ] as unknown as ChatHistoryItem[];

const text = (
  name: string,
  args: Record<string, unknown>,
  status: ToolStatus,
  options: { waiting?: boolean; elapsedMs?: number; others?: number } = {},
) =>
  currentActionText(state("c", name, args, status), {
    waiting: false,
    elapsedMs: 0,
    others: 0,
    ...options,
  });

describe("the action line of cn", () => {
  it("says the glyph, the kind, what it acts on and the state", () => {
    expect(
      text("Bash", { command: "npm test" }, "calling", { elapsedMs: 12_000 }),
    ).toBe("$ Terminal · npm test · running 12 s · ctrl+o for arguments");
    expect(text("Read", { filepath: "src/foo.ts" }, "generated")).toBe(
      "< Read · src/foo.ts · being checked · ctrl+o for arguments",
    );
    // A permission prompt has the keys: ctrl+o is not offered
    expect(
      text("Write", { filepath: "src/foo.ts" }, "generated", {
        waiting: true,
        others: 2,
      }),
    ).toBe("+ New file · src/foo.ts · waiting for you +2");
    expect(
      text("Fetch", { url: "https://u:pw@example.com/a?b=1" }, "calling"),
    ).toBe("@ Web · example.com · running · ctrl+o for arguments");
    expect(text("github_search", {}, "calling")).toBe(
      "* github_search · running · ctrl+o for arguments",
    );
  });

  it("names the call that waits, else the one that runs, and counts the rest", () => {
    const calls = history(
      state("a", "Bash", { command: "ls" }, "calling"),
      state("b", "Write", { filepath: "b" }, "generated"),
      state("d", "Read", { filepath: "d" }, "done"),
    );
    expect(primaryAction(calls, false)).toMatchObject({
      call: { toolCallId: "a" },
      others: 1,
    });
    expect(primaryAction(calls, true)?.call.toolCallId).toBe("b");
    // Nothing from before the person's last message
    expect(
      primaryAction([...calls, ...history().slice(0, 1)], false),
    ).toBeUndefined();
  });

  it("keeps its row for the turn and leaves with it", () => {
    const frame = (active: boolean) => {
      const ui = render(
        <Box>
          <CurrentActionLine chatHistory={[]} active={active} waiting={false} />
          <Text>prompt</Text>
        </Box>,
      );
      const out = ui.lastFrame() ?? "";
      ui.unmount();
      return out;
    };
    expect(frame(false)).toBe("prompt");
    expect(frame(true)).not.toBe("prompt");
  });

  it("hides a value under a secret name in the arguments it opens", () => {
    const lines = toolArgumentLines({ password: "hunter2-horse" }).join("\n");
    expect(lines).toContain("password:");
    expect(lines).not.toContain("hunter2");
  });

  describe("an action that ended", () => {
    afterEach(() => vi.useRealTimers());

    const frameAfter = async (
      end: ToolStatus,
      waitMs: number,
    ): Promise<string> => {
      vi.useFakeTimers();
      const line = (status: ToolStatus) => (
        <CurrentActionLine
          chatHistory={history(state("a", "Bash", { command: "ls" }, status))}
          active
          waiting={false}
        />
      );
      const ui = render(line("calling"));
      expect(ui.lastFrame()).toContain("running");
      ui.rerender(line(end));
      await vi.advanceTimersByTimeAsync(waitMs);
      const out = ui.lastFrame() ?? "";
      ui.unmount();
      return out;
    };

    it("stays for about two seconds, saying how it ended", async () => {
      expect(await frameAfter("done", 500)).toContain("Terminal · ls · done");
      expect(await frameAfter("errored", 500)).toContain("· failed");
      expect(await frameAfter("canceled", 500)).toContain("· cancelled");
      // Nothing to press Ctrl+O for once it ended
      expect(await frameAfter("done", 500)).not.toContain("ctrl+o");
    });

    it("leaves the line after that", async () => {
      const out = await frameAfter("done", 2_100);
      expect(out).not.toContain("Terminal");
      expect(out).not.toContain("done");
    });
  });
});
