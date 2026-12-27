import { describe, expect, it } from "vitest";

import type { EndedCommand } from "./backgroundNotice";
import {
  callGenerations,
  commandReports,
  reportKey,
  reportMessage,
  untold,
} from "./boundaryReports";

const ended = (over: Partial<EndedCommand> = {}): EndedCommand => ({
  key: "call_0",
  id: "cmd-1",
  command: "x",
  kind: "exited",
  exitCode: 0,
  ranMs: 1,
  tail: [],
  moreLines: 0,
  readWith: "read_command_output",
  ...over,
});
const history = (keys: string[]) => [
  {
    message: {
      role: "user",
      content: "",
      metadata: { source: "background-commands", keys },
    },
  },
];

describe("the report key", () => {
  it("is kind:id:generation", () => {
    const [report] = commandReports([ended()]);
    expect(reportKey(report)).toBe("command-ended:call_0:1");
    expect(reportMessage([report]).metadata.keys).toEqual([
      "command-ended:call_0:1",
    ]);
  });

  it("tells a reused id again, once", () => {
    const again = commandReports([ended({ generation: 2 })]);
    expect(untold(again, history(["command-ended:call_0:1"]))).toHaveLength(1);
    expect(untold(again, history(["command-ended:call_0:2"]))).toEqual([]);
  });

  it("counts a key without a generation, from an older history, as generation 1", () => {
    const old = history(["command-ended:call_0"]);
    expect(untold(commandReports([ended()]), old)).toEqual([]);
    expect(
      untold(commandReports([ended({ generation: 2 })]), old),
    ).toHaveLength(1);
  });

  it("takes the generation of a call id from how often the history made that call", () => {
    const call = (id: string) => ({
      message: { role: "assistant", toolCalls: [{ id }] },
    });
    expect([
      ...callGenerations([call("call_0"), call("b"), call("call_0")]),
    ]).toEqual([
      ["call_0", 2],
      ["b", 1],
    ]);
  });
});
