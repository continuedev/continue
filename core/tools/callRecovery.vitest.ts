import { RECOVERED_CALL_ID_PREFIX } from "@continuedev/openai-adapters";
import { describe, expect, it } from "vitest";

import {
  argumentShapeRecoveries,
  argumentTypeRecoveries,
  describeRecovery,
  hookRecovery,
  jsonRecovery,
  RECOVERED_ID_PREFIX,
  RECOVERY_SUMMARY_CHARS,
  recoveryLine,
  textCallRecovery,
  toolNameRecovery,
  withRecoveries,
} from "./callRecovery";
import { readArgsForTool } from "./parseArgs";

const SECRET = "sk-abcdefghijklmnopqrstuvwx";

describe("callRecovery", () => {
  it("knows a call recovered from text by the id openai-adapters gives it", () => {
    expect(RECOVERED_ID_PREFIX).toBe(RECOVERED_CALL_ID_PREFIX);
    expect(textCallRecovery(`${RECOVERED_CALL_ID_PREFIX}0_ab`, "ls")).toEqual([
      { kind: "text-call", before: "text in the reply", after: "a call to ls" },
    ]);
    expect(textCallRecovery("call_1", "ls")).toEqual([]);
  });

  it("keeps no secret in any summary", () => {
    const all = [
      jsonRecovery(`{"apiKey":"${SECRET}",}`, { apiKey: SECRET }),
      jsonRecovery(`{"password":"hunter2",}`, { password: "hunter2" }),
      ...argumentTypeRecoveries([
        { argument: "password", from: "hunter2", to: "hunter2 " },
        {
          argument: "options",
          from: `{"token":"hunter2"}`,
          to: { token: "hunter2" },
        },
      ]),
      ...argumentShapeRecoveries(
        { password: "hunter2" },
        { edits: [{ password: "hunter2" }] },
      ),
    ];
    const text = JSON.stringify(all) + all.map(describeRecovery).join();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("hunter2");
  });

  it("clips a long value", () => {
    const [r] = argumentTypeRecoveries([
      { argument: "items", from: `[${"1,".repeat(500)}1]`, to: [1] },
    ]);
    expect(r.before.length).toBeLessThanOrEqual(RECOVERY_SUMMARY_CHARS + 3);
  });

  it("records nothing for a shape that did not change, and nothing twice", () => {
    expect(argumentShapeRecoveries({ a: 1 }, { a: 1 })).toEqual([]);
    const rename = toolNameRecovery("Read", "read_file");
    expect(withRecoveries([rename], [rename])).toEqual([rename]);
  });

  it("does not count the order of keys as a change of shape", () => {
    expect(
      argumentShapeRecoveries(
        { edits: [{ new_string: "b", old_string: "a" }] },
        { edits: [{ old_string: "a", new_string: "b" }] },
      ),
    ).toEqual([]);
  });

  it("records a hook only when it changed the arguments", () => {
    expect(hookRecovery({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    expect(hookRecovery({ a: 1 }, { a: 2 })).toEqual([
      { kind: "hook", before: '{"a":1}', after: '{"a":2}' },
    ]);
  });

  it("does not say a call ran, since it may be refused", () => {
    const lines = [
      recoveryLine(textCallRecovery("recovered_0", "ls")),
      describeRecovery(toolNameRecovery("Read", "read_file")),
    ];
    for (const line of lines) expect(line).not.toMatch(/\b(ran|run)\b/);
  });

  it("says what changed in plain words and in one terminal line", () => {
    const rename = toolNameRecovery("Read", "read_file");
    expect(describeRecovery(rename)).toBe(
      "The model asked for Read, which is not a tool here. It was taken as read_file.",
    );
    expect(recoveryLine([rename])).toBe(
      "Recovered (tool name): Read -> read_file",
    );
    expect(
      recoveryLine([
        rename,
        ...argumentTypeRecoveries([{ argument: "n", from: "1", to: 1 }]),
      ]),
    ).toBe("Recovered: tool name, argument type");
  });
});

describe("readArgsForTool", () => {
  const schema = {
    type: "object",
    properties: { contents: { type: "string" }, limit: { type: "number" } },
  };

  it("gives the check the JSON text the tool gets for an object sent as a string parameter", () => {
    const read = readArgsForTool({ contents: { a: 1 }, limit: "10" }, schema);
    expect(read.args).toEqual({ contents: '{"a":1}', limit: 10 });
    expect(argumentTypeRecoveries(read.repairs)).toEqual([
      { kind: "argument-type", before: 'limit: "10"', after: "limit: 10" },
      {
        kind: "argument-type",
        before: "contents: an object or list",
        after: "contents: its JSON text",
      },
    ]);
  });

  it("changes nothing that already fits", () => {
    const args = { contents: "x", limit: 1 };
    expect(readArgsForTool(args, schema)).toEqual({ args, repairs: [] });
  });
});
