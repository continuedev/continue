import { newOutputMeter, noteOutput } from "core/llm/outputRate.js";
import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOutputReadingStore } from "../../stream/outputMeter.js";
import { ActivityStore } from "../activityStore.js";

import { ActivityLine } from "./ActivityLine.js";

// The spinner animates on its own clock; the row's text is what is tested
vi.mock("../LoadingAnimation.js", () => ({ LoadingAnimation: () => null }));

const NOW = new Date("2026-01-01T12:00:00Z").getTime();

describe("ActivityLine", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is empty when not visible", () => {
    const { lastFrame, unmount } = render(
      <ActivityLine
        visible={false}
        turnStart={NOW}
        running={[]}
        columns={80}
      />,
    );
    expect((lastFrame() ?? "").trim()).toBe("");
    unmount();
  });

  it("names the running tool and times it from its own start", async () => {
    const running = [
      {
        id: "a",
        name: "run_terminal_command",
        args: { command: "npm run build" },
        startedAt: NOW - 20_000,
      },
    ];
    const { lastFrame, unmount } = render(
      <ActivityLine
        visible={true}
        turnStart={NOW - 90_000}
        running={running}
        columns={120}
        extraHint="ctrl+b to background"
      />,
    );
    await vi.advanceTimersByTimeAsync(1000);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Running run_terminal_command npm, 21 s");
    expect(frame).toContain("turn 1 min 31 s");
    expect(frame).toContain("esc to interrupt");
    expect(frame).toContain("ctrl+b to background");
    unmount();
  });

  it("says it waits for the person, and the turn timer stands still", async () => {
    const approval = {
      kind: "permission" as const,
      toolName: "write_file",
      since: NOW,
    };
    const { lastFrame, unmount } = render(
      <ActivityLine
        visible={true}
        turnStart={NOW - 10_000}
        running={[]}
        approval={approval}
        columns={100}
      />,
    );
    await vi.advanceTimersByTimeAsync(5000);
    const early = lastFrame() ?? "";
    expect(early).toContain("Waiting for your approval: write_file, 5 s");
    expect(early).toContain("turn 10 s");
    await vi.advanceTimersByTimeAsync(10_000);
    const late = lastFrame() ?? "";
    expect(late).toContain("Waiting for your approval: write_file, 15 s");
    expect(late).toContain("turn 10 s");
    unmount();
  });

  it("follows the stream: thinking, then a stall hint after 15 s of silence", async () => {
    const store = new ActivityStore(NOW);
    store.begin(NOW);
    const { lastFrame, unmount } = render(
      <ActivityLine
        visible={true}
        turnStart={NOW}
        store={store}
        running={[]}
        columns={120}
      />,
    );
    expect(lastFrame()).toContain("Waiting for the model");
    store.data("thinking", 500);
    await vi.advanceTimersByTimeAsync(4000);
    expect(lastFrame()).toContain("Thinking, 500 characters, 4 s");
    expect(lastFrame()).not.toContain("no data for");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(lastFrame()).toContain(
      "no data for 24 s, the server may be stalled",
    );
    unmount();
  });

  it("shows the reply's rate while it streams, and none while a tool runs", async () => {
    const store = new ActivityStore(NOW);
    store.begin(NOW);
    const output = createOutputReadingStore();
    const meter = newOutputMeter();
    // 400 characters a second for two seconds: about 100 tok/s
    for (let t = 0; t <= 2000; t += 250) noteOutput(meter, NOW + t, 100);
    store.data("writing", 900, NOW);
    const row = (running: { id: string; name: string }[]) => (
      <ActivityLine
        visible={true}
        turnStart={NOW}
        store={store}
        output={output}
        running={running}
        toolsNamedBelow={true}
        columns={120}
      />
    );
    const { lastFrame, rerender, unmount } = render(row([]));
    await vi.advanceTimersByTimeAsync(2000);
    output.set({ meter, at: NOW + 2000 });
    // The row draws after the tick: a turn of the real loop lets it
    store.data("writing", 1, NOW + 2000);
    await vi.advanceTimersByTimeAsync(1000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lastFrame()).toMatch(/Writing a reply.*\) about [\d.]+ tok\/s/);
    rerender(row([{ id: "a", name: "read_file" }]));
    await vi.advanceTimersByTimeAsync(1000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lastFrame()).toContain("Running a tool");
    expect(lastFrame()).not.toContain("tok/s");
    unmount();
  });

  it("stays on one line however narrow the terminal", async () => {
    const running = [
      {
        id: "a",
        name: "read_file",
        args: { filepath: "a/very/long/path/".repeat(8) + "file.ts" },
        startedAt: NOW - 5000,
      },
    ];
    for (const columns of [30, 50, 80]) {
      const { lastFrame, unmount } = render(
        <ActivityLine
          visible={true}
          turnStart={NOW}
          running={running}
          columns={columns}
        />,
      );
      await vi.advanceTimersByTimeAsync(1000);
      const lines = (lastFrame() ?? "").split("\n").filter((l) => l.trim());
      expect(lines).toHaveLength(1);
      unmount();
    }
  });

  it("redraws at most once a second while the stream delivers data", async () => {
    const store = new ActivityStore(NOW);
    store.begin(NOW);
    const frames: string[] = [];
    const { frames: all, unmount } = render(
      <ActivityLine
        visible={true}
        turnStart={NOW}
        store={store}
        running={[]}
        columns={120}
      />,
    );
    store.data("writing", 1);
    const before = all.length;
    for (let i = 0; i < 50; i++) {
      store.data("writing", 10);
      await vi.advanceTimersByTimeAsync(10);
    }
    // 500 ms and 50 chunks: no draw of its own for any chunk
    expect(all.length - before).toBeLessThanOrEqual(1);
    frames.push(...all);
    unmount();
  });
});
