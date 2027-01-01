import { describe, expect, it, vi } from "vitest";
import { isStaleEditorError, retryOnStaleEditor } from "./staleEditor";

const stale = () =>
  new Error("Illegal argument: TextEditor(vs.editor.ICodeEditor:1,$model35)");

describe("retryOnStaleEditor", () => {
  it("returns the result without refreshing when the first run works", async () => {
    const refresh = vi.fn(async () => {});
    await expect(
      retryOnStaleEditor(async () => 7, refresh, 3, 0),
    ).resolves.toBe(7);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes and runs again after a stale editor, up to success", async () => {
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(stale())
      .mockRejectedValueOnce(stale())
      .mockResolvedValueOnce("ok");
    const refresh = vi.fn(async () => {});
    await expect(retryOnStaleEditor(run, refresh, 3, 0)).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("throws the stale error after the last attempt", async () => {
    const run = vi.fn(async () => {
      throw stale();
    });
    await expect(retryOnStaleEditor(run, async () => {}, 3, 0)).rejects.toThrow(
      /TextEditor\(/,
    );
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("throws any other error at once", async () => {
    const run = vi.fn(async () => {
      throw new Error("disk full");
    });
    const refresh = vi.fn(async () => {});
    await expect(retryOnStaleEditor(run, refresh, 3, 0)).rejects.toThrow(
      "disk full",
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("runs once when attempts is 1", async () => {
    const run = vi.fn(async () => {
      throw stale();
    });
    await expect(
      retryOnStaleEditor(run, async () => {}, 1, 0),
    ).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("isStaleEditorError", () => {
  it("recognises VS Code's message for an editor that is gone", () => {
    expect(
      isStaleEditorError(
        new Error(
          "Illegal argument: TextEditor(vs.editor.ICodeEditor:1,$model35)",
        ),
      ),
    ).toBe(true);
    expect(
      isStaleEditorError(
        "illegal argument: TextEditor(vs.editor.ICodeEditor:2,$model9)",
      ),
    ).toBe(true);
  });
  it("does not take other errors for it", () => {
    expect(isStaleEditorError(new Error("Illegal argument: range"))).toBe(
      false,
    );
    expect(isStaleEditorError(new Error("connection reset"))).toBe(false);
    expect(isStaleEditorError(undefined)).toBe(false);
    expect(isStaleEditorError(null)).toBe(false);
    expect(isStaleEditorError({})).toBe(false);
  });
});
