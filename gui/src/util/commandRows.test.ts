import type { CommandSummary } from "core/util/commandSummary";
import { describe, expect, it } from "vitest";
import {
  clock,
  FINISHED_LISTED_MS,
  runningCount,
  sessionRows,
  stateLabel,
  untoldRows,
} from "./commandRows";

const row = (over: Partial<CommandSummary>): CommandSummary => ({
  id: "cmd-1",
  toolCallId: "call_1",
  command: "npm test",
  state: "running",
  startedAt: 1000,
  lastLine: "",
  background: true,
  untold: false,
  ...over,
});

describe("sessionRows", () => {
  it("lists background commands core gave this session, running first", () => {
    const all = [
      row({
        id: "a",
        toolCallId: "mine_old",
        state: "exited",
        exitCode: 0,
        endedAt: 5000,
      }),
      row({ id: "c", toolCallId: "mine_run", startedAt: 3000 }),
      row({ id: "d", toolCallId: "mine_fg", background: false }),
      row({ id: "e", toolCallId: "mine_run2", startedAt: 2000 }),
      row({ id: "f", toolCallId: "subagent_bg", startedAt: 2500 }),
    ];
    expect(sessionRows(all, 6000).map((r) => r.id)).toEqual([
      "e",
      "f",
      "c",
      "a",
    ]);
  });

  it("drops finished commands after a while", () => {
    const all = [row({ state: "exited", exitCode: 0, endedAt: 1000 })];
    expect(sessionRows(all, 1000 + FINISHED_LISTED_MS)).toHaveLength(1);
    expect(sessionRows(all, 1001 + FINISHED_LISTED_MS)).toHaveLength(0);
  });
});

describe("clock", () => {
  it("has a fixed shape", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65_000)).toBe("1:05");
    expect(clock(3_723_000)).toBe("1:02:03");
  });
});

describe("stateLabel and counts", () => {
  it("uses plain words", () => {
    expect(stateLabel(row({}))).toBe("Running");
    expect(stateLabel(row({ state: "exited", exitCode: 0 }))).toBe("Finished");
    expect(stateLabel(row({ state: "exited", exitCode: 2 }))).toBe(
      "Failed (exit 2)",
    );
    expect(stateLabel(row({ state: "stopped-by-person" }))).toBe("Stopped");
    expect(runningCount([row({}), row({ state: "exited" })])).toBe(1);
  });
});

describe("untoldRows", () => {
  it("offers ended commands the agent has not been told of", () => {
    const rows = [
      row({ toolCallId: "a", state: "exited", untold: true }),
      row({ toolCallId: "b", state: "exited", untold: true }),
      row({ toolCallId: "c", state: "running", untold: false }),
      row({ toolCallId: "d", state: "exited", untold: false }),
    ];
    expect(
      untoldRows(rows, new Set(["command-ended:b"])).map((r) => r.toolCallId),
    ).toEqual(["a"]);
  });
});
