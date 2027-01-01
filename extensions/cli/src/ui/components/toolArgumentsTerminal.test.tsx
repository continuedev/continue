import type { ChatHistoryItem } from "core/index.js";
import { render } from "ink-testing-library";
import React from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { currentActionText, primaryAction } from "../currentAction.js";
import {
  resetToolArgumentsExpanded,
  toggleToolArgumentsExpanded,
} from "../toolArgumentsExpand.js";

import { ToolArgsDetail } from "./ToolArgsDetail.js";
import { ToolArgumentsPanel } from "./ToolArgumentsPanel.js";

/**
 * Arguments are the model's text. None of it may drive the person's terminal
 * or reorder what they read: control and bidirectional characters are written
 * out as their code points.
 */

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(7);
const HOSTILE = [
  `echo ${ESC}]0;owned${BEL}`,
  `${ESC}[2J${ESC}[1;1Hclear`,
  `${String.fromCharCode(0x9b)}31mred`,
  `${String.fromCharCode(0x9d)}52;c;eA==${BEL}`,
  `a${String.fromCharCode(0x202e)}cod.exe`,
  "over\rwrite",
  "line two\ttabbed",
].join("\n");

/** What ink itself writes (colours) is not the arguments' doing. */
const DRIVES =
  /\u001b\]|\u001b\[2J|\u001b\[1;1H|[\u0007\u0080-\u009f\u202a-\u202e\u2066-\u2069]|\r(?!\n)/;

const history = (args: Record<string, unknown>): ChatHistoryItem[] => [
  {
    message: { role: "assistant", content: "" },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: "c1",
        status: "calling",
        toolCall: {
          id: "c1",
          type: "function",
          function: { name: "Bash", arguments: JSON.stringify(args) },
        },
        parsedArgs: args,
      },
    ],
  },
];

const args = { command: HOSTILE, [`na${ESC}[2Jme`]: { nested: HOSTILE } };

beforeEach(() => resetToolArgumentsExpanded());

describe("terminal control characters in arguments", () => {
  it("are written out in the approval's argument list", () => {
    const out = render(<ToolArgsDetail toolArgs={args} />).lastFrame()!;
    expect(out).not.toMatch(DRIVES);
    expect(out).toContain("U+001B");
    expect(out).toContain("U+202E");
  });

  it("are written out in the Ctrl+O panel and its title", () => {
    toggleToolArgumentsExpanded();
    const out = render(
      <ToolArgumentsPanel chatHistory={history(args)} />,
    ).lastFrame()!;
    expect(out).not.toMatch(DRIVES);
    expect(out).toContain("U+001B");
  });

  it("are written out on the actions line", () => {
    const call = primaryAction(history(args), false)!.call;
    const out = currentActionText(call, {
      waiting: false,
      elapsedMs: 0,
      others: 0,
    });
    expect(out).not.toMatch(DRIVES);
  });
});
