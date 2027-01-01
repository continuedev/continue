import { describe, expect, it } from "vitest";

import {
  chatCompletionStreamWithBackoff,
  withExponentialBackoff,
} from "./exponentialBackoff.js";

/** Stop during the wait between two tries ends the wait at once. */
describe("Stop during the retry wait", () => {
  const options = {
    initialDelay: 30000,
    maxDelay: 30000,
    jitter: false,
    maxRetries: 3,
  };
  const overloaded = () =>
    Object.assign(new Error("overloaded"), { status: 529 });

  const settled = (work: Promise<unknown>) =>
    Promise.race([
      work.then(
        () => "resolved",
        () => "rejected",
      ),
      new Promise((r) => setTimeout(() => r("still waiting"), 3000)),
    ]);

  it("ends a streamed request's wait, and sends nothing more", async () => {
    const stop = new AbortController();
    let tries = 0;
    const stream = withExponentialBackoff(
      async () => {
        tries++;
        throw overloaded();
      },
      stop.signal,
      options,
    );
    setTimeout(() => stop.abort(), 100);

    expect(await settled(stream.next())).toBe("rejected");
    expect(tries).toBe(1);
  });

  it("ends the wait of a request that failed to start", async () => {
    const stop = new AbortController();
    let tries = 0;
    const work = chatCompletionStreamWithBackoff(
      {
        chatCompletionStream: () => {
          tries++;
          throw overloaded();
        },
      } as any,
      { model: "test", messages: [], stream: true },
      stop.signal,
      options,
    );
    setTimeout(() => stop.abort(), 100);

    expect(await settled(work)).toBe("rejected");
    expect(tries).toBe(1);
  });
});
