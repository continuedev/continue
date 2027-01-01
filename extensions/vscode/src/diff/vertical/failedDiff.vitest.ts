import { DiffLine } from "core";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A document that takes real edits, so what is left after a revert is real
const state = vi.hoisted(() => ({ editor: undefined as any }));

vi.mock("vscode", () => {
  class Position {
    constructor(
      public line: number,
      public character: number,
    ) {}
    translate(lines: number) {
      return new Position(this.line + lines, this.character);
    }
  }
  class Range {
    start: Position;
    end: Position;
    constructor(a: any, b: any, c?: number, d?: number) {
      this.start = c === undefined ? a : new Position(a, b);
      this.end = c === undefined ? b : new Position(c, d!);
    }
    with(start?: Position, end?: Position) {
      return new Range(start ?? this.start, end ?? this.end);
    }
  }
  class Selection extends Range {
    active: Position;
    constructor(anchor: Position, active: Position) {
      super(anchor, active);
      this.active = active;
    }
  }
  return {
    Position,
    Range,
    Selection,
    DecorationRangeBehavior: { ClosedClosed: 1 },
    TextEditorRevealType: { Default: 0 },
    commands: { executeCommand: vi.fn() },
    window: {
      createTextEditorDecorationType: () => ({ dispose() {} }),
      onDidChangeActiveTextEditor: () => ({ dispose() {} }),
      get activeTextEditor() {
        return state.editor;
      },
      visibleTextEditors: [],
      showTextDocument: vi.fn(),
      showErrorMessage: vi.fn(async () => undefined),
    },
    workspace: { onDidChangeTextDocument: () => ({ dispose() {} }) },
    env: { openExternal: vi.fn() },
    Uri: { parse: (s: string) => s },
  };
});

vi.mock("../../extension/EditOutcomeTracker", () => ({
  editOutcomeTracker: { trackEditInteraction: vi.fn() },
}));

import * as vscode from "vscode";
import { handleLLMError } from "../../util/errorHandling";
import { VerticalDiffManager } from "./manager";

function fakeEditor(initial: string) {
  let text = initial;
  // An editor edit is a round trip in VS Code; a test can make it one
  let slow = false;
  const offset = (p: { line: number; character: number }) => {
    const lines = text.split("\n");
    if (p.line >= lines.length) return text.length;
    const before = lines.slice(0, p.line).join("\n").length + (p.line ? 1 : 0);
    return before + Math.min(p.character, lines[p.line].length);
  };
  const document = {
    uri: { toString: () => "file:///w/a.ts" },
    version: 1,
    getText: (range?: any) =>
      range ? text.slice(offset(range.start), offset(range.end)) : text,
    lineAt: (i: number) => ({ text: text.split("\n")[i] ?? "" }),
    get lineCount() {
      return text.split("\n").length;
    },
  };
  const splice = (from: number, to: number, value: string) => {
    text = text.slice(0, from) + value + text.slice(to);
    document.version++;
  };
  return {
    slowEdits: () => {
      slow = true;
    },
    document,
    selection: new vscode.Selection(
      new vscode.Position(0, 0),
      new vscode.Position(0, 0),
    ),
    setDecorations() {},
    revealRange() {},
    async edit(callback: (builder: any) => void) {
      if (slow) await new Promise((resolve) => setTimeout(resolve, 5));
      callback({
        insert: (p: any, value: string) => splice(offset(p), offset(p), value),
        delete: (r: any) => splice(offset(r.start), offset(r.end), ""),
        replace: (r: any, value: string) =>
          splice(offset(r.start), offset(r.end), value),
      });
      return true;
    },
  };
}

const ORIGINAL = "a\nb\nc";

async function* stops(lines: DiffLine[], message = "socket hang up") {
  yield* lines;
  throw new Error(message);
}

function setup() {
  const sent: any[] = [];
  const webview = {
    request: vi.fn(async (type: string, data: any) => {
      if (type === "updateApplyState") sent.push(data);
    }),
  };
  state.editor = fakeEditor(ORIGINAL);
  const manager = new VerticalDiffManager(webview as any, {} as any, {} as any);
  return { manager, sent };
}

const apply = (
  manager: VerticalDiffManager,
  stream: AsyncGenerator<DiffLine>,
) => manager.streamDiffLines(stream, true, "stream", "call");

describe("a diff stream that throws part-way", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(vscode.window.showErrorMessage).mockClear();
  });

  it("says the diff failed, with the file as left, before the error", async () => {
    const { manager, sent } = setup();

    await expect(
      apply(manager, stops([{ type: "new", line: "x" }])),
    ).rejects.toThrow("socket hang up");

    // Already sent when the error arrives, and marked as not an accept
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      status: "closed",
      failed: true,
      fileContent: ORIGINAL,
    });
    expect(sent[0].rejected).toBeUndefined();
  });

  it.each<[string, DiffLine[]]>([
    ["a removed line not yet drawn back", [{ type: "old", line: "a" }]],
    [
      "a drawn block and a pending one",
      [
        { type: "old", line: "a" },
        { type: "new", line: "x" },
        { type: "same", line: "b" },
        { type: "old", line: "c" },
      ],
    ],
  ])("restores the file as it was: %s", async (_name, lines) => {
    const { manager, sent } = setup();

    await expect(apply(manager, stops(lines))).rejects.toThrow(
      "socket hang up",
    );

    expect(state.editor.document.getText()).toBe(ORIGINAL);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      status: "closed",
      failed: true,
      fileContent: ORIGINAL,
    });
  });

  it("keeps what the person typed meanwhile, and says the file differs", async () => {
    const { manager, sent } = setup();
    async function* typedInto(): AsyncGenerator<DiffLine> {
      yield { type: "old", line: "a" };
      await state.editor.edit((builder: any) =>
        builder.insert(new vscode.Position(9, 0), "\ntyped"),
      );
      throw new Error("socket hang up");
    }

    await expect(apply(manager, typedInto())).rejects.toThrow("socket hang up");

    expect(state.editor.document.getText()).toBe(`${ORIGINAL}\ntyped`);
    expect(sent[0]).toMatchObject({
      status: "closed",
      failed: true,
      fileContent: `${ORIGINAL}\ntyped`,
    });
  });

  it("is the person's rejection when they rejected it and the provider threw on abort", async () => {
    const { manager, sent } = setup();
    state.editor.slowEdits();
    async function* aborted(): AsyncGenerator<DiffLine> {
      yield { type: "new", line: "x" };
      void manager.clearForfileUri("file:///w/a.ts", false, true);
      throw new Error("Request was aborted.");
    }

    await expect(apply(manager, aborted())).rejects.toThrow("aborted");

    // Sent before the error reaches the chat, so the call is cancelled first
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      status: "closed",
      rejected: true,
      fileContent: ORIGINAL,
    });
    expect(sent[0].failed).toBeUndefined();
  });

  it("shows a Lemonade error once and keeps its reason", async () => {
    const { manager } = setup();

    const thrown = await apply(
      manager,
      stops([], "Could not reach Lemonade at localhost:8000"),
    ).catch((e) => e);

    expect(thrown.message).toContain("Could not reach Lemonade");
    // What the webview protocol does with it next: not a second notification,
    // and not a reply without the reason
    expect(await handleLLMError(thrown)).toBe(false);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
  });

  it("does not swallow an error it showed as a notification", async () => {
    const { manager } = setup();

    await expect(
      apply(manager, stops([], "lemonade server is not running")),
    ).rejects.toThrow("lemonade server is not running");
  });
});

describe("rejecting one block at a time", () => {
  async function diffed() {
    const { manager, sent } = setup();
    await manager.instantApplyDiff(ORIGINAL, "a\nB\nc", "stream", "call");
    sent.length = 0;
    return { manager, sent };
  }

  it("says the person rejected the diff when every block was rejected", async () => {
    const { manager, sent } = await diffed();

    await manager.acceptRejectVerticalDiffBlock(false, "file:///w/a.ts", 0);

    expect(sent[0]).toMatchObject({ status: "closed", rejected: true });
  });

  it("does not say so for an accepted block", async () => {
    const { manager, sent } = await diffed();

    await manager.acceptRejectVerticalDiffBlock(true, "file:///w/a.ts", 0);

    expect(sent[0].status).toBe("closed");
    expect(sent[0].rejected).toBeUndefined();
  });
});

describe("a diff the person accepted part of", () => {
  const URI = "file:///w/a.ts";

  async function twoBlocks() {
    const { manager, sent } = setup();
    await manager.instantApplyDiff(ORIGINAL, "A\nb\nC", "stream", "call");
    sent.length = 0;
    return { manager, sent };
  }

  const closes = (sent: any[]) => sent.filter((s) => s.status === "closed");

  it.each([
    ["accept one, then Reject All", true, false],
    ["accept one, reject the last", true, "block"],
    ["reject one, then Accept All", false, true],
    ["reject one, accept the last", false, "block"],
  ] as const)("%s", async (_name, first, then) => {
    const { manager, sent } = await twoBlocks();

    await manager.acceptRejectVerticalDiffBlock(first, URI, 0);
    if (then === "block") {
      await manager.acceptRejectVerticalDiffBlock(!first, URI, 0);
      await new Promise((resolve) => setTimeout(resolve, 0));
    } else {
      await manager.clearForfileUri(URI, then, !then);
    }

    expect(closes(sent).length).toBeGreaterThan(0);
    for (const close of closes(sent)) {
      expect(close.partlyRejected).toBe(true);
      expect(close.rejected).toBeUndefined();
    }
  });

  it("is not said when every block went the same way", async () => {
    const { manager, sent } = await twoBlocks();

    await manager.acceptRejectVerticalDiffBlock(false, URI, 0);
    await manager.acceptRejectVerticalDiffBlock(false, URI, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(closes(sent)[0].rejected).toBe(true);
    for (const close of closes(sent)) {
      expect(close.partlyRejected).toBeUndefined();
    }
  });
});
