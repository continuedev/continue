import { Editor } from "@tiptap/react";
import { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { isUndoRedoKey, keepUndoRedoInEditor } from "./handleMetaKeyIssues";

const chord = (key: string, shiftKey = false, altKey = false) => ({
  key,
  shiftKey,
  altKey,
});

describe("isUndoRedoKey", () => {
  it("is true for the chords the editor binds", () => {
    expect(isUndoRedoKey(chord("z"))).toBe(true);
    expect(isUndoRedoKey(chord("Z", true))).toBe(true);
    expect(isUndoRedoKey(chord("y"))).toBe(true);
  });

  it("takes z and y in either case, as Caps Lock sends them", () => {
    expect(isUndoRedoKey(chord("Z"))).toBe(true);
    expect(isUndoRedoKey(chord("z", true))).toBe(true);
    expect(isUndoRedoKey(chord("Y"))).toBe(true);
  });

  it("is false for y with Shift, which the editor does not bind", () => {
    expect(isUndoRedoKey(chord("Y", true))).toBe(false);
    expect(isUndoRedoKey(chord("y", true))).toBe(false);
  });

  it("is false with Alt held", () => {
    expect(isUndoRedoKey(chord("z", false, true))).toBe(false);
    expect(isUndoRedoKey(chord("Z", true, true))).toBe(false);
    expect(isUndoRedoKey(chord("y", false, true))).toBe(false);
  });

  it("is false for any other key", () => {
    expect(isUndoRedoKey(chord("x"))).toBe(false);
    expect(isUndoRedoKey(chord("Enter"))).toBe(false);
  });
});

describe("keepUndoRedoInEditor", () => {
  const dom = document.createElement("div");
  const inside = dom.appendChild(document.createElement("p"));
  const editor = { view: { dom } } as unknown as Editor;

  const press = (
    key: string,
    { shiftKey = false, altKey = false, target = inside as Node } = {},
  ) => {
    const stopPropagation = vi.fn();
    const e = {
      key,
      shiftKey,
      altKey,
      target,
      stopPropagation,
    } as unknown as KeyboardEvent;
    return { kept: keepUndoRedoInEditor(e, editor), stopPropagation };
  };

  it("stops undo and redo pressed in the editor", () => {
    for (const [key, shiftKey] of [
      ["z", false],
      ["Z", true],
      ["y", false],
    ] as const) {
      const { kept, stopPropagation } = press(key, { shiftKey });
      expect(kept).toBe(true);
      expect(stopPropagation).toHaveBeenCalledTimes(1);
    }
  });

  it("leaves Shift+Y and Alt chords to the host", () => {
    for (const mods of [
      { key: "Y", shiftKey: true },
      { key: "z", altKey: true },
      { key: "y", altKey: true },
    ]) {
      const { kept, stopPropagation } = press(mods.key, mods);
      expect(kept).toBe(false);
      expect(stopPropagation).not.toHaveBeenCalled();
    }
  });

  it("leaves a key pressed outside the editor alone", () => {
    const { kept, stopPropagation } = press("z", {
      target: document.createElement("div"),
    });
    expect(kept).toBe(false);
    expect(stopPropagation).not.toHaveBeenCalled();
  });
});
