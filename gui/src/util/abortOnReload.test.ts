import { afterEach, describe, expect, it, vi } from "vitest";

import { listenForPageHideAbort, postAbortAll } from "./abortOnReload";

function messenger() {
  return { post: vi.fn() };
}

describe("postAbortAll", () => {
  it("posts abortAll", () => {
    const ide = messenger();
    postAbortAll(ide);
    expect(ide.post).toHaveBeenCalledTimes(1);
    expect(ide.post).toHaveBeenCalledWith("abortAll", undefined);
  });

  it("does nothing without a messenger", () => {
    expect(() => postAbortAll(undefined)).not.toThrow();
    expect(() => postAbortAll(null)).not.toThrow();
  });
});

describe("listenForPageHideAbort", () => {
  let stop: (() => void) | undefined;

  afterEach(() => {
    stop?.();
    stop = undefined;
  });

  it("posts abortAll on pagehide", () => {
    const ide = messenger();
    stop = listenForPageHideAbort(ide);
    window.dispatchEvent(new Event("pagehide"));
    expect(ide.post).toHaveBeenCalledWith("abortAll", undefined);
  });

  it("posts abortAll on beforeunload", () => {
    const ide = messenger();
    stop = listenForPageHideAbort(ide);
    window.dispatchEvent(new Event("beforeunload"));
    expect(ide.post).toHaveBeenCalledWith("abortAll", undefined);
  });

  it("stops posting after unsubscribe", () => {
    const ide = messenger();
    stop = listenForPageHideAbort(ide);
    stop();
    stop = undefined;
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("beforeunload"));
    expect(ide.post).not.toHaveBeenCalled();
  });
});
