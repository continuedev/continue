import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { setupStore } from "../store";
import { abortStream } from "./sessionSlice";

describe("a store's first stream aborter", () => {
  it("is its own: a Stop in one store does not abort the next store's first stream", () => {
    const first = setupStore({ ideMessenger: new MockIdeMessenger() });
    const firstAborter = first.getState().session.streamAborter;
    // The webview's load does this (ParallelListeners, cancelStream)
    first.dispatch(abortStream());
    expect(firstAborter.signal.aborted).toBe(true);

    const second = setupStore({ ideMessenger: new MockIdeMessenger() });
    expect(second.getState().session.streamAborter).not.toBe(firstAborter);
    expect(second.getState().session.streamAborter.signal.aborted).toBe(false);
  });
});
