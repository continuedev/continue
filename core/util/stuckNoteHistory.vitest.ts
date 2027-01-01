import { afterEach, describe, expect, it } from "vitest";
import type { ChatHistoryItem, ToolCall, ToolStatus } from "../index.js";
import { STUCK_NOTE_MARK } from "./stuckNotes";
import {
  appendStuckNoteToResult,
  historyWithToolResult,
  resetIdeStuckHistory,
  stuckNoteForHistory,
  stuckNoteForIdeCall,
  stuckNotesEnabled,
} from "./stuckNoteHistory";
import { stuckNoteForGuiCall } from "./stuckNoteGui";

function item(
  name: string,
  args: Record<string, unknown>,
  output: string,
  status: ToolStatus,
  id: string,
): ChatHistoryItem {
  return {
    message: { role: "assistant", content: "" },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: id,
        toolCall: {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
        status,
        parsedArgs: args,
        output: [{ content: output, name: "Tool Result", description: "" }],
      },
    ],
  } as ChatHistoryItem;
}

const failing = (command: string, id: string) =>
  item(
    "run_terminal_command",
    { command },
    "Error: Cannot find module 'x'",
    "errored",
    id,
  );

function call(id: string, command: string): ToolCall {
  return {
    id,
    type: "function",
    function: {
      name: "run_terminal_command",
      arguments: JSON.stringify({ command }),
    },
  };
}

describe("stuckNoteForHistory", () => {
  afterEach(() => {
    delete process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES;
    resetIdeStuckHistory();
  });

  const stuck = [
    failing("npm test --silent", "1"),
    failing("npm test --verbose", "2"),
  ];

  it("gives a note once a signal reaches note", () => {
    expect(stuckNoteForHistory(stuck.slice(0, 1))).toBeUndefined();
    expect(stuckNoteForHistory(stuck)).toContain("same error");
    expect(stuckNoteForHistory(stuck)).toContain(
      "Do not send that call or a small rewrite",
    );
  });

  it("ignores a note already appended to a result", () => {
    const noted = stuck.map((h, i) => {
      const copy = structuredClone(h);
      copy.toolCallStates![0].output![0].content += `${STUCK_NOTE_MARK}old ${i}`;
      return copy;
    });
    expect(stuckNoteForHistory(noted)).toBe(stuckNoteForHistory(stuck));
  });

  it("is quiet for a healthy history", () => {
    const h = [
      item("read_file", { filepath: "a.ts" }, "a", "done", "1"),
      item("read_file", { filepath: "b.ts" }, "b", "done", "2"),
    ];
    expect(stuckNoteForHistory(h)).toBeUndefined();
  });

  it("can be turned off", () => {
    process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES = "1";
    expect(stuckNotesEnabled()).toBe(false);
    expect(stuckNoteForHistory(stuck)).toBeUndefined();
  });

  it("leaves repeat-call to the repeat guard", () => {
    const r = item("read_file", { filepath: "a.ts" }, "x", "done", "1");
    const again = item("read_file", { filepath: "a.ts" }, "x", "done", "2");
    const third = item("read_file", { filepath: "a.ts" }, "x", "done", "3");
    expect(stuckNoteForHistory([r, again, third])).toBeUndefined();
  });
});

describe("stuckNoteForIdeCall", () => {
  afterEach(() => {
    delete process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES;
    resetIdeStuckHistory();
  });

  it("writes the current result onto a history that still has the call unfinished", () => {
    const history = [
      failing("npm test --silent", "1"),
      item(
        "run_terminal_command",
        { command: "npm test --verbose" },
        "",
        "calling",
        "2",
      ),
    ];
    const patched = historyWithToolResult(
      history,
      call("2", "npm test --verbose"),
      "Error: Cannot find module 'x'",
      true,
    );
    expect(stuckNoteForHistory(patched)).toContain("same error");
  });

  it("counts a previous result this process already returned", () => {
    expect(
      stuckNoteForIdeCall(
        "s",
        [],
        call("1", "npm test --silent"),
        "Error: Cannot find module 'x'",
        true,
      ),
    ).toBeUndefined();
    expect(
      stuckNoteForIdeCall(
        "s",
        [],
        call("2", "npm test --verbose"),
        "Error: Cannot find module 'x'",
        true,
      ),
    ).toContain("same error");
  });
});

describe("appendStuckNoteToResult", () => {
  const note = `${STUCK_NOTE_MARK}same error`;

  it("appends to the last context item", () => {
    const out = appendStuckNoteToResult(
      {
        contextItems: [
          { name: "a", description: "", content: "one" },
          { name: "b", description: "", content: "two" },
        ],
      },
      note,
    );
    expect(out.contextItems![0].content).toBe("one");
    expect(out.contextItems![1].content).toBe(`two${note}`);
  });

  it("appends to errorMessage when the tool threw", () => {
    const out = appendStuckNoteToResult(
      { contextItems: [], errorMessage: "boom" },
      note,
    );
    expect(out.errorMessage).toBe(`boom${note}`);
  });
});

describe("stuckNoteForGuiCall", () => {
  afterEach(() => {
    delete process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES;
  });

  it("gives a note from the live history plus this unfinished call", () => {
    const history = [
      failing("npm test --silent", "1"),
      item(
        "run_terminal_command",
        { command: "npm test --verbose" },
        "",
        "calling",
        "2",
      ),
    ];
    expect(
      stuckNoteForGuiCall(
        history,
        call("2", "npm test --verbose"),
        "Error: Cannot find module 'x'",
        true,
      ),
    ).toContain("same error");
  });

  it("can be turned off", () => {
    process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES = "1";
    const history = [
      failing("npm test --silent", "1"),
      failing("npm test --verbose", "2"),
    ];
    expect(
      stuckNoteForGuiCall(
        history,
        call("2", "npm test --verbose"),
        "Error: Cannot find module 'x'",
        true,
      ),
    ).toBeUndefined();
  });
});
