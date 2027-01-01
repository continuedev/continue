import { afterAll, describe, expect, it } from "vitest";

/*
 * A test that passes its timeout is reported as failed, but nothing stops its
 * body: it runs on beside the tests after it, in the same window, document and
 * React. Seen under load: the body of a timed-out AddToChat test posted its
 * `addToChat` message into the next test's editor ("Added 1 folder ..." where
 * that test had sent one file twice), and the body of a timed-out CustomPolicy
 * test left React's act() scope open, after which every later render of the
 * file stayed empty ("Unable to find an element", eleven times).
 *
 * setupTests.ts therefore does not run the rest of a file once one of its
 * tests has timed out. This file has such a test on purpose.
 */
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("after a test of the file has timed out", () => {
  let laterBodies = 0;

  it.fails(
    "(a test that passes its timeout and keeps running)",
    async () => {
      await pause(150);
      window.dispatchEvent(
        new MessageEvent("message", { data: "from the test that timed out" }),
      );
    },
    20,
  );

  it("no later test of the file runs beside what is left of it", async () => {
    laterBodies++;
    const heard: unknown[] = [];
    const listen = (event: MessageEvent) => heard.push(event.data);
    window.addEventListener("message", listen);
    await pause(400);
    window.removeEventListener("message", listen);
    expect(heard).toEqual([]);
  });

  afterAll(() => {
    expect(laterBodies).toBe(0);
  });
});
