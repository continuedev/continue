import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockStore } from "../../util/test/mockStore";
import { newSession, setActive } from "../slices/sessionSlice";
import type { AppThunkDispatch, RootState } from "../store";
import { cancelStream } from "./cancelStream";
import { streamThunkWrapper } from "./streamThunkWrapper";

describe("overloaded stream retries", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function startBackoff() {
    vi.useFakeTimers();
    const store = createMockStore();
    const dispatch = store.dispatch as AppThunkDispatch;
    const run = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("HTTP 529 overloaded"))
      .mockResolvedValue(undefined);
    const pending = dispatch(streamThunkWrapper(run)).unwrap();
    return { store, dispatch, run, pending };
  }

  it("retries an uninterrupted stream after the delay", async () => {
    const { run, pending } = startBackoff();
    await vi.advanceTimersByTimeAsync(1999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("respects cancellation during backoff", async () => {
    const { dispatch, run, pending } = startBackoff();
    await vi.advanceTimersByTimeAsync(1000);
    await dispatch(cancelStream());
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each(["same", "new"])(
    "leaves a newer stream in the %s session alone",
    async (session) => {
      const { store, dispatch, run, pending } = startBackoff();
      await vi.advanceTimersByTimeAsync(1000);
      if (session === "new") dispatch(newSession());
      dispatch(setActive());
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
      expect((store.getState() as RootState).session.isStreaming).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    },
  );
});
