import type { ChatHistoryItem } from "core/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  EXPANDED_ARGUMENT_ROWS,
  isToolArgumentsExpanded,
  lastToolCall,
  onToolArgumentsExpandedChange,
  resetToolArgumentsExpanded,
  toggleToolArgumentsExpanded,
  toolArgumentLines,
} from "./toolArgumentsExpand.js";

const FAKE = "fake-token-value-for-tests";

describe("tool arguments toggle", () => {
  beforeEach(() => resetToolArgumentsExpanded());

  it("starts closed, flips on each toggle and tells its listeners", () => {
    const listener = vi.fn();
    const off = onToolArgumentsExpandedChange(listener);
    expect(isToolArgumentsExpanded()).toBe(false);
    expect(toggleToolArgumentsExpanded()).toBe(true);
    expect(toggleToolArgumentsExpanded()).toBe(false);
    expect(listener.mock.calls).toEqual([[true], [false]]);
    off();
    toggleToolArgumentsExpanded();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("lastToolCall", () => {
  const item = (ids: string[]): ChatHistoryItem =>
    ({
      message: { role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: ids.map((id) => ({ toolCallId: id })),
    }) as unknown as ChatHistoryItem;
  const text = {
    message: { role: "assistant", content: "x" },
  } as ChatHistoryItem;

  it("is the newest call, past later messages without one", () => {
    expect(
      lastToolCall([item(["a"]), item(["b", "c"]), text])?.toolCallId,
    ).toBe("c");
    expect(lastToolCall([text])).toBeUndefined();
  });
});

describe("toolArgumentLines", () => {
  it("lists every argument: one line beside its name, several under it, other values as JSON", () => {
    expect(
      toolArgumentLines({
        file_path: "src/foo.ts",
        content: "one\ntwo",
        overwrite: true,
        options: { deep: [1] },
      }),
    ).toEqual([
      "file_path: src/foo.ts",
      "content:",
      "  one",
      "  two",
      "overwrite: true",
      "options:",
      "  {",
      '    "deep": [',
      "      1",
      "    ]",
      "  }",
    ]);
  });

  it("shows a long command whole, past what the transcript's title keeps", () => {
    const command = `echo ${"x".repeat(300)} THE-END`;
    expect(toolArgumentLines({ command })).toEqual([`command: ${command}`]);
  });

  it("hides a secret value but keeps the variable name", () => {
    const lines = toolArgumentLines({ command: `API_KEY=${FAKE} npm test` });
    expect(lines.join("\n")).toContain("API_KEY=");
    expect(lines.join("\n")).toContain("npm test");
    expect(lines.join("\n")).not.toContain(FAKE);
  });

  it("keeps the first rows of a 5,000-line value and counts the rest", () => {
    const content = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join(
      "\n",
    );
    const lines = toolArgumentLines({ file_path: "a.ts", content });
    expect(lines).toHaveLength(EXPANDED_ARGUMENT_ROWS + 1);
    expect(lines[0]).toBe("file_path: a.ts");
    expect(lines.at(-1)).toBe("(4986 more lines not shown)");
  });

  it("is empty for a call with no arguments or arguments that are not an object", () => {
    expect(toolArgumentLines({})).toEqual([]);
    expect(toolArgumentLines(undefined)).toEqual([]);
    expect(toolArgumentLines("text")).toEqual([]);
  });
});
