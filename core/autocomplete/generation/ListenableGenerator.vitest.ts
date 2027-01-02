import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ListenableGenerator } from "./ListenableGenerator";

describe("ListenableGenerator", () => {
  // The delays are the test's own clock: fake timers make the order of
  // yields and subscriptions the same on a loaded machine as on an idle one
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Helper function to create an async generator
  async function* asyncGenerator<T>(values: T[], delay = 0) {
    for (const value of values) {
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      yield value;
    }
  }

  it("should yield values from the source generator via tee()", async () => {
    const values = [1, 2, 3];
    const source = asyncGenerator(values);
    const onError = vi.fn();

    const lg = new ListenableGenerator<number>(
      source,
      onError,
      new AbortController(),
    );

    const result: number[] = [];
    for await (const value of lg.tee()) {
      result.push(value);
    }

    expect(result).toEqual(values);
    expect(onError).not.toHaveBeenCalled();
  });

  it("should allow listeners to receive values", async () => {
    const values = [1, 2, 3];
    const source = asyncGenerator(values, 10); // Introduce delay to simulate async behavior
    const onError = vi.fn();

    const lg = new ListenableGenerator<number>(
      source,
      onError,
      new AbortController(),
    );

    const listener = vi.fn();

    // Add listener after some delay to simulate late subscription
    setTimeout(() => {
      lg.listen(listener);
    }, 15);

    // Wait for generator to finish
    await vi.advanceTimersByTimeAsync(50);

    expect(listener).toHaveBeenCalledWith(1);
    expect(listener).toHaveBeenCalledWith(2);
    expect(listener).toHaveBeenCalledWith(3);
    // Listener should receive null at the end
    expect(listener).toHaveBeenCalledWith(null);
  });

  it("should buffer values for listeners added after some values have been yielded", async () => {
    const values = [1, 2, 3];
    const source = asyncGenerator(values, 10);
    const onError = vi.fn();

    const lg = new ListenableGenerator<number>(
      source,
      onError,
      new AbortController(),
    );

    const initialListener = vi.fn();

    lg.listen(initialListener);

    // Wait for the first value to be yielded
    await vi.advanceTimersByTimeAsync(15);

    // Add a second listener
    const newListener = vi.fn();
    lg.listen(newListener);

    // Wait for generator to finish
    await vi.advanceTimersByTimeAsync(50);

    // Both listeners should have received all values
    [initialListener, newListener].forEach((listener) => {
      expect(listener).toHaveBeenCalledWith(1);
      expect(listener).toHaveBeenCalledWith(2);
      expect(listener).toHaveBeenCalledWith(3);
      expect(listener).toHaveBeenCalledWith(null);
    });
  });

  it("should handle cancellation", async () => {
    const values = [1, 2, 3, 4, 5];
    const source = asyncGenerator(values, 10);
    const onError = vi.fn();

    const lg = new ListenableGenerator<number>(
      source,
      onError,
      new AbortController(),
    );

    const result: number[] = [];
    const teeIterator = lg.tee();

    const consume = async () => {
      for await (const value of teeIterator) {
        result.push(value);
        if (value === 3) {
          lg.cancel();
        }
      }
    };

    const consuming = consume();
    await vi.advanceTimersByTimeAsync(100);
    await consuming;

    expect(result).toEqual([1, 2, 3]);
    expect(lg["_isEnded"]).toBe(true);
  });

  it("wakes a waiting tee() when cancel runs before any yield", async () => {
    vi.useRealTimers();
    async function* neverYields() {
      await new Promise(() => {});
    }
    const lg = new ListenableGenerator<number>(
      neverYields(),
      vi.fn(),
      new AbortController(),
    );
    const consume = (async () => {
      const result: number[] = [];
      for await (const value of lg.tee()) {
        result.push(value);
      }
      return result;
    })();
    await Promise.resolve();
    lg.cancel();
    await expect(
      Promise.race([
        consume,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("tee hung after cancel")), 500),
        ),
      ]),
    ).resolves.toEqual([]);
  });

  it("lets listen() after cancel receive buffered values then null", async () => {
    const values = [1, 2, 3];
    const source = asyncGenerator(values);
    const lg = new ListenableGenerator<number>(
      source,
      vi.fn(),
      new AbortController(),
    );
    await vi.advanceTimersByTimeAsync(10);
    lg.cancel();
    const listener = vi.fn();
    lg.listen(listener);
    expect(listener).toHaveBeenCalledWith(1);
    expect(listener).toHaveBeenCalledWith(2);
    expect(listener).toHaveBeenCalledWith(3);
    expect(listener).toHaveBeenCalledWith(null);
  });

  it("should call onError when the source generator throws an error", async () => {
    async function* errorGenerator() {
      yield 1;
      throw new Error("Test error");
    }

    const source = errorGenerator();
    const onError = vi.fn();

    const lg = new ListenableGenerator<number>(
      source,
      onError,
      new AbortController(),
    );

    const result: number[] = [];
    for await (const value of lg.tee()) {
      result.push(value);
    }

    expect(result).toEqual([1]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(new Error("Test error"));
  });

  it("should notify listeners when the generator ends", async () => {
    const values = [1, 2, 3];
    const source = asyncGenerator(values);
    const onError = vi.fn();

    const lg = new ListenableGenerator<number>(
      source,
      onError,
      new AbortController(),
    );

    const listener = vi.fn();
    lg.listen(listener);

    // Wait for the generator to finish
    await vi.advanceTimersByTimeAsync(10);

    expect(listener).toHaveBeenCalledWith(1);
    expect(listener).toHaveBeenCalledWith(2);
    expect(listener).toHaveBeenCalledWith(3);
    expect(listener).toHaveBeenCalledWith(null);
  });
});
