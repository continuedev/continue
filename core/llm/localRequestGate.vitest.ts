import { afterEach, describe, expect, it } from "vitest";

import {
  acquireLocalRequestSlot,
  resetLocalRequestGates,
  withLocalRequestGate,
  withLocalRequestGateStream,
} from "./localRequestGate";

const LOCAL_A = "http://127.0.0.1:8080/v1/";
const LOCAL_A_NOSLASH = "http://127.0.0.1:8080/v1";
const LOCAL_B = "http://127.0.0.1:8081/v1/";
const CLOUD = "https://api.openai.com/v1/";

afterEach(() => {
  resetLocalRequestGates();
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("localRequestGate", () => {
  it("makes a second local request wait until the first releases", async () => {
    const first = await acquireLocalRequestSlot(LOCAL_A);
    let secondStarted = false;
    const second = acquireLocalRequestSlot(LOCAL_A).then((release) => {
      secondStarted = true;
      return release;
    });
    await delay(20);
    expect(secondStarted).toBe(false);
    first();
    const releaseSecond = await second;
    expect(secondStarted).toBe(true);
    releaseSecond();
  });

  it("treats a trailing slash as the same apiBase", async () => {
    const first = await acquireLocalRequestSlot(LOCAL_A);
    let secondStarted = false;
    const second = acquireLocalRequestSlot(LOCAL_A_NOSLASH).then((release) => {
      secondStarted = true;
      return release;
    });
    await delay(20);
    expect(secondStarted).toBe(false);
    first();
    (await second)();
    expect(secondStarted).toBe(true);
  });

  it("does not start a waiter that is aborted, and does not take the slot", async () => {
    const first = await acquireLocalRequestSlot(LOCAL_A);
    const waiter = new AbortController();
    let started = false;
    const pending = acquireLocalRequestSlot(LOCAL_A, waiter.signal).then(
      (release) => {
        started = true;
        return release;
      },
    );
    await delay(10);
    waiter.abort();
    await expect(pending).rejects.toThrow();
    expect(started).toBe(false);

    first();
    const next = await acquireLocalRequestSlot(LOCAL_A);
    next();
  });

  it("does not serialize cloud requests", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const run = () =>
      withLocalRequestGate(CLOUD, undefined, async () => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await delay(30);
        concurrent--;
      });
    await Promise.all([run(), run()]);
    expect(maxConcurrent).toBe(2);
  });

  it("does not serialize a model with no apiBase", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const run = () =>
      withLocalRequestGate(undefined, undefined, async () => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await delay(30);
        concurrent--;
      });
    await Promise.all([run(), run()]);
    expect(maxConcurrent).toBe(2);
  });

  it("lets two different local apiBases run at once", async () => {
    const first = await acquireLocalRequestSlot(LOCAL_A);
    let secondStarted = false;
    const second = acquireLocalRequestSlot(LOCAL_B).then((release) => {
      secondStarted = true;
      return release;
    });
    await delay(20);
    expect(secondStarted).toBe(true);
    first();
    (await second)();
  });

  it("holds the slot until a stream finishes", async () => {
    let releaseHold!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    async function* firstStream() {
      yield "a";
      await held;
      return "done";
    }

    const first = withLocalRequestGateStream(LOCAL_A, undefined, firstStream());
    expect((await first.next()).value).toBe("a");

    let secondStarted = false;
    const second = acquireLocalRequestSlot(LOCAL_A).then((release) => {
      secondStarted = true;
      return release;
    });
    await delay(20);
    expect(secondStarted).toBe(false);

    releaseHold();
    expect((await first.next()).done).toBe(true);
    (await second)();
    expect(secondStarted).toBe(true);
  });
});
