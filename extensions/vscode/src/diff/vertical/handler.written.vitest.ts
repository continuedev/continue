import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  window: {
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    activeTextEditor: undefined,
    visibleTextEditors: [],
  },
  commands: { executeCommand: vi.fn() },
}));
vi.mock("./decorations", () => {
  class Manager {
    ranges = [];
    clear() {}
  }
  return {
    AddedLineDecorationManager: Manager,
    RemovedLineDecorationManager: Manager,
    belowIndexDecorationType: {},
    indexDecorationType: {},
  };
});

import { VerticalDiffHandler } from "./handler";

/** The arguments of the close that `clear` reports. */
async function closed(
  accept: boolean,
  rejectedByPerson: boolean,
  before: (handler: any) => void = () => {},
) {
  const onStatusUpdate = vi.fn();
  const editor = {
    document: { uri: { toString: () => "file:///w/a.ts" }, getText: () => "x" },
    setDecorations: () => {},
  };
  const handler = new VerticalDiffHandler(
    0,
    0,
    editor as any,
    new Map(),
    () => {},
    () => {},
    { onStatusUpdate },
  );
  vi.spyOn(handler as any, "clearDecorations").mockImplementation(() => {});
  vi.spyOn(handler as any, "deleteRangeLines").mockResolvedValue(undefined);
  vi.spyOn(handler as any, "unifiedRejectAll").mockResolvedValue(undefined);
  before(handler);
  await handler.clear(accept, rejectedByPerson);
  const [status, , , rejected, , , written] = onStatusUpdate.mock.calls[0];
  return { status, rejected, written };
}

describe("VerticalDiffHandler.clear says whether the file was written", () => {
  it("written when accepted", async () => {
    expect(await closed(true, false)).toEqual({
      status: "closed",
      rejected: false,
      written: true,
    });
  });

  // Making room for a new diff, or after an error: the edit is discarded
  it.each([true, false])(
    "not written when not accepted (rejected by the person: %s)",
    async (byPerson) => {
      expect(await closed(false, byPerson)).toEqual({
        status: "closed",
        rejected: byPerson,
        written: false,
      });
    },
  );

  // The accepted block is in the file, so the close vouches for fileContent
  it("written when the rest is rejected after a block was accepted", async () => {
    const kept = (handler: any) => (handler.acceptedBlock = true);
    expect(await closed(false, true, kept)).toEqual({
      status: "closed",
      rejected: false,
      written: true,
    });
  });

  it("not written when the diff failed", async () => {
    const failed = (handler: any) => (handler.failed = true);
    expect((await closed(false, false, failed)).written).toBe(false);
  });
});
