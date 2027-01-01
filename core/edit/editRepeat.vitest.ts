import { describe, expect, it } from "vitest";
import { incompleteResultPrefix } from "../util/truncatedJson";
import { EditNotAppliedReason, repeatedEditResult } from "./editFailure";
import { editRepeatOf, type EditStep, failuresInARow } from "./editRepeat";

const ARGS = { filepath: "src/a.ts", old_string: "a = 1", new_string: "a = 2" };
const FAILED =
  "single_find_and_replace did not change src/a.ts: the old text was not found in the file.\nmore";

const failedEdit = (
  result = FAILED,
  args: unknown = ARGS,
  extra: Partial<EditStep> = {},
): EditStep =>
  ({
    kind: "call",
    tool: "single_find_and_replace",
    args,
    failed: true,
    readonly: false,
    result,
    ...extra,
  }) as EditStep;
const read: EditStep = {
  kind: "call",
  tool: "read_file",
  args: { filepath: "src/a.ts" },
  failed: false,
  readonly: true,
};
const command: EditStep = {
  kind: "call",
  tool: "run_terminal_command",
  args: { command: "npm run fix" },
  failed: false,
  readonly: false,
};

describe("editRepeatOf", () => {
  it("is the 2nd identical call right after a failed one", () => {
    expect(
      editRepeatOf([failedEdit()], "single_find_and_replace", ARGS),
    ).toEqual({
      count: 2,
      firstResult: FAILED,
      firstFailure:
        "single_find_and_replace did not change src/a.ts: the old text was not found in the file.",
    });
  });

  it("ignores key order: the same arguments in another order are the same call", () => {
    const reordered = {
      new_string: "a = 2",
      old_string: "a = 1",
      filepath: "src/a.ts",
    };
    expect(
      editRepeatOf([failedEdit()], "single_find_and_replace", reordered)?.count,
    ).toBe(2);
  });

  it("counts the 3rd, and quotes the first failure, not the repeat notice", () => {
    const steps = [failedEdit(), failedEdit("a repeat notice")];
    const repeat = editRepeatOf(steps, "single_find_and_replace", ARGS);
    expect(repeat?.count).toBe(3);
    expect(repeat?.firstResult).toBe(FAILED);
  });

  it("a read in between changes nothing: still a repeat", () => {
    expect(
      editRepeatOf([failedEdit(), read], "single_find_and_replace", ARGS)
        ?.count,
    ).toBe(2);
  });

  it("starts again after a call that may change a file", () => {
    expect(
      editRepeatOf([failedEdit(), command], "single_find_and_replace", ARGS),
    ).toBeUndefined();
  });

  it("starts again after a message from the person", () => {
    expect(
      editRepeatOf(
        [failedEdit(), { kind: "user" }],
        "single_find_and_replace",
        ARGS,
      ),
    ).toBeUndefined();
  });

  it("starts again after a successful identical edit, or a different edit", () => {
    const succeeded = failedEdit(undefined, ARGS, { failed: false });
    expect(
      editRepeatOf([succeeded], "single_find_and_replace", ARGS),
    ).toBeUndefined();
    const other = failedEdit(FAILED, { ...ARGS, old_string: "b = 1" });
    expect(
      editRepeatOf([other], "single_find_and_replace", ARGS),
    ).toBeUndefined();
  });

  it("starts again when the file text the call read is not what the failed one read", () => {
    const before = failedEdit(FAILED, ARGS, { fileText: "a = 0\n" });
    expect(
      editRepeatOf([before], "single_find_and_replace", ARGS, "a = 1\n"),
    ).toBeUndefined();
    expect(
      editRepeatOf([before], "single_find_and_replace", ARGS, "a = 0\n")?.count,
    ).toBe(2);
  });
});

describe("failuresInARow", () => {
  const prefix = incompleteResultPrefix("multi_edit");
  const incomplete: EditStep = {
    kind: "call",
    tool: "multi_edit",
    args: {},
    failed: true,
    readonly: false,
    result: `${prefix}, so it was not run`,
  };
  const matches = (r: string) => r.startsWith(prefix);

  it("counts calls to the tool in a row, over calls to other tools", () => {
    expect(failuresInARow([], "multi_edit", matches)).toBe(1);
    expect(failuresInARow([incomplete], "multi_edit", matches)).toBe(2);
    expect(
      failuresInARow([incomplete, read, incomplete], "multi_edit", matches),
    ).toBe(3);
  });

  it("ends the run at a call to the tool that went otherwise, or the person", () => {
    const ok: EditStep = { ...incomplete, failed: false, result: "done" };
    expect(failuresInARow([incomplete, ok], "multi_edit", matches)).toBe(1);
    expect(
      failuresInARow([incomplete, { kind: "user" }], "multi_edit", matches),
    ).toBe(1);
  });
});

describe("repeatedEditResult", () => {
  const base = {
    tool: "single_find_and_replace",
    file: "src/a.ts",
    firstFailure:
      "single_find_and_replace did not change src/a.ts: the old text was not found in the file.",
  };

  it("the 2nd quotes what failed, says nothing changed, and does not coach a rewrite", () => {
    const text = repeatedEditResult({ ...base, cause: "not-found", count: 2 });
    expect(text).toBe(
      'single_find_and_replace did not change src/a.ts: this call is identical to the one just before it, which failed: "single_find_and_replace did not change src/a.ts: the old text was not found in the file.".\nsrc/a.ts is as it was then, so this call fails the same way, and it was not applied.\nDo not send this call again, or a small rewrite of it. Tell the person which change you were trying to make, and that the edit does not apply, if the work cannot continue.',
    );
  });

  it("an apply failure's repeat does not name another tool", () => {
    const text = repeatedEditResult({
      ...base,
      tool: "edit_existing_file",
      cause: "apply-failed",
      notApplied: EditNotAppliedReason.NoApplyModel,
      count: 2,
      firstFailure:
        "edit_existing_file did not change src/a.ts: the apply step failed.",
    });
    expect(text).not.toContain("Make the change with single_find_and_replace");
    expect(text).toContain("Do not send this call again");
  });

  it("from the 3rd it says to stop and tell the person", () => {
    for (const count of [3, 4]) {
      const text = repeatedEditResult({ ...base, cause: "not-found", count });
      expect(text).toContain(
        `this is the ${count === 3 ? "3rd" : "4th"} identical single_find_and_replace call in a row`,
      );
      expect(text).toContain("Stop sending this edit.");
      expect(text).toContain("Do not send this call again");
    }
  });
});
