import { describe, expect, it } from "vitest";
import { cardBodyKeys, toolArgRows } from "./toolArgRows";

describe("toolArgRows", () => {
  it("shows leftover arguments and leaves out a value the title already has", () => {
    expect(
      toolArgRows(
        { filepath: "src/auth.ts", startLine: 10, endLine: 40 },
        "Continuous read src/auth.ts",
      ),
    ).toEqual([
      { key: "startLine", value: "10" },
      { key: "endLine", value: "40" },
    ]);
  });

  it("leaves out a short number the title already wrote", () => {
    expect(
      toolArgRows(
        { filepath: "src/auth.ts", startLine: 10, endLine: 40 },
        "Continuous read lines 10-40 of src/auth.ts",
      ),
    ).toEqual([]);
  });

  it("shows poll arguments as themselves", () => {
    expect(
      toolArgRows({
        id: "cmd-3",
        grep: "error",
        waitSeconds: 30,
      }),
    ).toEqual([
      { key: "id", value: "cmd-3" },
      { key: "grep", value: "error" },
      { key: "waitSeconds", value: "30" },
    ]);
  });

  it("leaves the command id off a poll or stop card", () => {
    expect(
      toolArgRows(
        { id: "cmd-3", grep: "error", waitSeconds: 30 },
        "",
        cardBodyKeys("read_command_output"),
      ),
    ).toEqual([
      { key: "grep", value: "error" },
      { key: "waitSeconds", value: "30" },
    ]);
  });

  it("shows strings as themselves, not as JSON", () => {
    expect(toolArgRows({ query: 'say "hello"' })).toEqual([
      { key: "query", value: 'say "hello"' },
    ]);
  });

  it("skips a body the card already draws", () => {
    expect(
      toolArgRows(
        { filepath: "src/foo.ts", contents: "export const x = 1;\n" },
        "Continuous wants to create src/foo.ts",
        cardBodyKeys("create_new_file"),
      ),
    ).toEqual([]);
  });
});
