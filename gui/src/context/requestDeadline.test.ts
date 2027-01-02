import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  awaitReply,
  defaultRequestDeadlineMs,
  SHORT_REQUEST_DEADLINE_MS,
} from "./requestDeadline";

describe("the git root request", () => {
  // The JetBrains handler does not answer when git cannot be started
  it("gives up, so Copy as patch can say so", () => {
    expect(defaultRequestDeadlineMs("getGitRootPath")).toBe(
      SHORT_REQUEST_DEADLINE_MS,
    );
  });
});

describe("awaitReply", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a messenger that never replies yields an error result, not a hang", async () => {
    const stop = vi.fn();
    const reply = awaitReply(() => stop, "history/load", 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(reply).resolves.toMatchObject({
      status: "error",
      done: true,
      error: expect.stringContaining("history/load"),
    });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("a reply in time wins and cancels the deadline", async () => {
    let send: (v: string) => void = () => {};
    const reply = awaitReply<string>(
      (resolve) => {
        send = resolve;
        return () => {};
      },
      "history/load",
      1000,
    );
    send("ok");
    await expect(reply).resolves.toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("with no deadline it waits and sets no timer", () => {
    void awaitReply(() => () => {}, "tools/call", undefined);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("defaultRequestDeadlineMs", () => {
  it("covers quick calls and leaves long-running ones open", () => {
    expect(defaultRequestDeadlineMs("history/save")).toBeUndefined();
    expect(defaultRequestDeadlineMs("history/load")).toBeUndefined();
    expect(defaultRequestDeadlineMs("history/saveDelta")).toBeUndefined();
    expect(defaultRequestDeadlineMs("history/list")).toBe(
      SHORT_REQUEST_DEADLINE_MS,
    );
    expect(defaultRequestDeadlineMs("history/share")).toBeUndefined();
    expect(defaultRequestDeadlineMs("tools/call")).toBeUndefined();
    expect(defaultRequestDeadlineMs("mcp/startAuthentication")).toBeUndefined();
  });
});
