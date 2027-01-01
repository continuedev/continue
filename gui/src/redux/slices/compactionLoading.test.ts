import { describe, expect, it } from "vitest";
import { sessionSlice, setCompactionLoading } from "./sessionSlice";

const reducer = sessionSlice.reducer;
const empty = reducer(undefined, { type: "init" });

describe("compactionLoading", () => {
  it("starts empty", () => {
    expect(empty.compactionLoading).toEqual({});
  });

  it("stores when it began and the size it summarises", () => {
    const s = reducer(
      empty,
      setCompactionLoading({
        index: 7,
        loading: true,
        startedAt: 1000,
        spanTokens: 182_000,
      }),
    );
    expect(s.compactionLoading).toEqual({
      7: { startedAt: 1000, spanTokens: 182_000 },
    });
  });

  it("leaves the size out when it was not known", () => {
    const s = reducer(
      empty,
      setCompactionLoading({ index: 3, loading: true, startedAt: 5 }),
    );
    expect(s.compactionLoading[3]).toEqual({ startedAt: 5 });
    expect("spanTokens" in s.compactionLoading[3]).toBe(false);
  });

  it("stores the request Stop aborts", () => {
    const s = reducer(
      empty,
      setCompactionLoading({
        index: 3,
        loading: true,
        startedAt: 5,
        requestId: "req-1",
      }),
    );
    expect(s.compactionLoading[3]).toEqual({
      startedAt: 5,
      requestId: "req-1",
    });
  });

  it("removes the entry when it ends", () => {
    const started = reducer(
      empty,
      setCompactionLoading({ index: 3, loading: true, startedAt: 5 }),
    );
    const s = reducer(
      started,
      setCompactionLoading({ index: 3, loading: false }),
    );
    expect(s.compactionLoading).toEqual({});
  });
});
