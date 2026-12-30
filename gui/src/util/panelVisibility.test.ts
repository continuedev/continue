import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPanelVisible,
  resetPanelVisibility,
  usePanelVisible,
} from "./panelVisibility";
import { hostSaysPanelVisible } from "./test/panelVisibility";

let state: DocumentVisibilityState;
beforeEach(() => {
  state = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
});
afterEach(() => {
  resetPanelVisibility();
  vi.restoreAllMocks();
});

const pageBecomes = (next: DocumentVisibilityState) =>
  act(() => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
  });

describe("whether the panel is visible", () => {
  it("is the page's own state while no host has said", () => {
    const { result } = renderHook(usePanelVisible);
    expect(result.current).toBe(true);
    pageBecomes("hidden");
    expect(result.current).toBe(false);
    pageBecomes("visible");
    expect(result.current).toBe(true);
  });

  it("is the host's word once it has been given", async () => {
    const { result } = renderHook(usePanelVisible);
    await hostSaysPanelVisible(false);
    expect(document.visibilityState).toBe("visible");
    expect(result.current).toBe(false);
    pageBecomes("visible");
    expect(result.current).toBe(false);
    await hostSaysPanelVisible(true);
    expect(result.current).toBe(true);
  });

  it("is known to what mounts after the host said it", async () => {
    await hostSaysPanelVisible(false);
    expect(renderHook(usePanelVisible).result.current).toBe(false);
  });

  it("ignores a message without an answer", () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { messageType: "panelVisibility", messageId: "1" },
      }),
    );
    window.dispatchEvent(new MessageEvent("message", { data: undefined }));
    expect(isPanelVisible()).toBe(true);
  });
});
