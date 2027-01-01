import type { ChatHistoryItem, ToolStatus } from "core/index.js";
import { render } from "ink-testing-library";
import React from "react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  resetToolArgumentsExpanded,
  toggleToolArgumentsExpanded,
} from "../toolArgumentsExpand.js";

import { ToolArgumentsPanel } from "./ToolArgumentsPanel.js";

const FAKE = "fake-token-value-for-tests";

function history(
  args: Record<string, unknown>,
  status: ToolStatus = "calling",
): ChatHistoryItem[] {
  return [
    {
      message: { role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "c1",
          status,
          toolCall: {
            id: "c1",
            type: "function",
            function: { name: "Bash", arguments: JSON.stringify(args) },
          },
          parsedArgs: args,
        },
      ],
    },
  ] as unknown as ChatHistoryItem[];
}

function frameOf(node: React.ReactElement): string {
  const { lastFrame, unmount } = render(node);
  const out = lastFrame() ?? "";
  unmount();
  return out;
}

describe("ToolArgumentsPanel", () => {
  beforeEach(() => resetToolArgumentsExpanded());

  it("shows nothing until ctrl+o opens it", () => {
    expect(
      frameOf(<ToolArgumentsPanel chatHistory={history({ command: "ls" })} />),
    ).toBe("");
  });

  it("opens and closes on the toggle while mounted", async () => {
    const { lastFrame, unmount } = render(
      <ToolArgumentsPanel chatHistory={history({ command: "npm test" })} />,
    );
    expect(lastFrame()).toBe("");
    toggleToolArgumentsExpanded();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lastFrame()).toContain("command: npm test");
    toggleToolArgumentsExpanded();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lastFrame()).toBe("");
    unmount();
  });

  it.each<[ToolStatus, string]>([
    ["generated", "waiting"],
    ["calling", "running"],
    ["done", "done"],
    ["errored", "failed"],
    ["canceled", "cancelled"],
  ])("lists every argument of a call that is %s", (status, word) => {
    toggleToolArgumentsExpanded();
    const out = frameOf(
      <ToolArgumentsPanel
        chatHistory={history(
          { command: "npm test", timeout: 30, cwd: "packages/app" },
          status,
        )}
      />,
    );
    expect(out).toContain("Arguments of");
    expect(out).toContain(`· ${word} ·`);
    expect(out).toContain("ctrl+o hides them");
    expect(out).toContain("command: npm test");
    expect(out).toContain("timeout: 30");
    expect(out).toContain("cwd: packages/app");
  });

  it("hides a secret value", () => {
    toggleToolArgumentsExpanded();
    const out = frameOf(
      <ToolArgumentsPanel
        chatHistory={history({ command: `API_KEY=${FAKE} npm test` })}
      />,
    );
    expect(out).toContain("API_KEY=");
    expect(out).not.toContain(FAKE);
  });

  it("says so when there is no call or no argument", () => {
    toggleToolArgumentsExpanded();
    expect(frameOf(<ToolArgumentsPanel chatHistory={[]} />)).toContain(
      "Nothing to show yet",
    );
    expect(frameOf(<ToolArgumentsPanel chatHistory={history({})} />)).toContain(
      "This action has no arguments.",
    );
  });
});
