import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it } from "vitest";

import { MemoizedMessage } from "./MemoizedMessage.js";

const item = (recoveries?: unknown) =>
  ({
    message: { role: "assistant", content: "" },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: "c1",
        status: "done",
        toolCall: {
          id: "c1",
          type: "function",
          function: { name: "read_file", arguments: "{}" },
        },
        parsedArgs: {},
        recoveries,
      },
    ],
  }) as any;

describe("MemoizedMessage: a repaired call", () => {
  it("prints one line under the call saying what was changed", () => {
    const { lastFrame } = render(
      <MemoizedMessage
        index={0}
        item={item([{ kind: "tool-name", before: "read_file", after: "Read" }])}
      />,
    );
    expect(lastFrame()).toContain("Recovered (tool name): read_file -> Read");
  });

  it("prints no such line for a call that ran as sent", () => {
    const { lastFrame } = render(<MemoizedMessage index={0} item={item()} />);
    expect(lastFrame()).not.toContain("Recovered");
  });
});
