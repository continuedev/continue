import { describe, expect, it } from "vitest";

import { ContinueError, ContinueErrorReason } from "../util/errors";
import { isBlocked } from "../util/stuckSignals";

import {
  cancelledEditResult,
  editFailureCauseOf,
  editFailureResult,
  EditNotAppliedReason,
  type EditFailure,
  type EditFailureCause,
} from "./editFailure";
import {
  executeFindAndReplace,
  executeMultiFindAndReplace,
} from "./searchAndReplace/performReplace";

const FILE = "src/app.ts";

/** The error an edit raises, as the IDE receives it: a reason and a message. */
function raised(run: () => unknown): ContinueError {
  try {
    run();
  } catch (e) {
    if (e instanceof ContinueError) return e;
    throw e;
  }
  throw new Error("the edit did not fail");
}

function resultFor(tool: string, error: ContinueError): string {
  return editFailureResult({
    tool,
    file: FILE,
    cause: editFailureCauseOf(error.reason),
    detail: error.message,
  });
}

describe("editFailureResult: one fixture per cause", () => {
  it("the old text was not found", () => {
    const error = raised(() =>
      executeFindAndReplace("const a = 1;\n", "const b = 2;", "x", false),
    );
    const text = resultFor("single_find_and_replace", error);
    expect(text).toMatch(
      /^single_find_and_replace did not change src\/app\.ts: the old text was not found in the file\.\n/,
    );
    // Core's own detail (the closest region) is kept
    expect(text).toContain(error.message);
    // The region's lines are attached, so the step is to copy from them
    expect(text).toContain("The file's lines 1 to 1 as they are now");
    expect(text).toMatch(
      /\nsrc\/app\.ts is unchanged\. The lines of src\/app\.ts nearest to old_string are shown above as they are now: build old_string from them, copied exactly \(a few lines, enough to occur once\)\.$/,
    );
  });

  it("with no region close to old_string, says where else to look", () => {
    const error = raised(() =>
      executeFindAndReplace("alpha\nbeta\n", "zzzz qqqq", "x", false),
    );
    const text = resultFor("single_find_and_replace", error);
    expect(text).toMatch(
      /Read the part of src\/app\.ts you mean with read_file and copy old_string from that output\. If the text is not there, it may be in another file \(grep_search for a distinctive word of it\) or already changed\.$/,
    );
  });

  it("the old text was found more than once", () => {
    const error = raised(() =>
      executeFindAndReplace("a = 1;\na = 1;\n", "a = 1;", "a = 2;", false),
    );
    const text = resultFor("single_find_and_replace", error);
    expect(text).toMatch(
      /^single_find_and_replace did not change src\/app\.ts: the old text was found more than once\.\n/,
    );
    expect(text).toContain("appears 2 times in the file, at lines 1, 2");
    expect(text).toMatch(
      /\nsrc\/app\.ts is unchanged\. Add a line from just before or after the place you mean, so old_string occurs once \(the places are listed above\), or set replace_all to true to change every one\.$/,
    );
  });

  it("a multi_edit says no edit was written, also the ones that matched", () => {
    const error = raised(() =>
      executeMultiFindAndReplace("one\ntwo\n", [
        { old_string: "one", new_string: "1" },
        { old_string: "three", new_string: "3" },
      ]),
    );
    const text = resultFor("multi_edit", error);
    expect(text).toContain(
      "Edit at index 1: old_string was not found in the file as edits 0 to 0 left it",
    );
    expect(text).toContain(
      "src/app.ts is unchanged: multi_edit writes all of its edits or none.",
    );
    expect(text).toContain(
      "The edits before the failing one apply first, so its old_string must match the text they leave.",
    );
  });

  it("the file changed since it was read", () => {
    expect(
      editFailureResult({
        tool: "edit_existing_file",
        file: FILE,
        cause: "apply-failed",
        notApplied: EditNotAppliedReason.FileChanged,
      }),
    ).toBe(
      "edit_existing_file did not change src/app.ts: the file changed since it was read (it was typed in, or changed on disk). Nothing from this call was written.\nsrc/app.ts changed after this edit read it, so the edit was built from text that is no longer there. Read src/app.ts with read_file and build the edit from what it holds now.",
    );
  });

  it("the file does not exist", () => {
    expect(
      editFailureResult({
        tool: "multi_edit",
        file: FILE,
        cause: editFailureCauseOf(ContinueErrorReason.FileNotFound),
        detail: "File src/app.ts does not exist",
      }),
    ).toBe(
      "multi_edit did not change src/app.ts: the file does not exist. Nothing was written.\nNo file is at this path. Find the real path with ls or file_glob_search and edit that path; to make a new file, use create_new_file.",
    );
  });

  it("the person rejected the apply", () => {
    expect(
      cancelledEditResult("single_find_and_replace", { filepath: FILE }),
    ).toBe(
      "The person rejected this single_find_and_replace edit of src/app.ts. src/app.ts is unchanged. Do not send the same edit again.",
    );
    // Only the edit tools: any other cancelled call keeps its own text
    expect(cancelledEditResult("run_terminal_command", {})).toBeUndefined();
  });

  it("the apply step failed, with its message", () => {
    expect(
      editFailureResult({
        tool: "edit_existing_file",
        file: FILE,
        cause: "apply-failed",
        detail: "Connection refused",
      }),
    ).toBe(
      "edit_existing_file did not change src/app.ts: the apply step failed.\nConnection refused.\nAn apply that fails can stop part-way, so src/app.ts may hold part of this edit. Tell the person that the apply step failed.",
    );
  });

  it("the apply step failed for a reason the IDE named", () => {
    expect(
      editFailureResult({
        tool: "edit_existing_file",
        file: FILE,
        cause: "apply-failed",
        notApplied: EditNotAppliedReason.NoDiffView,
      }),
    ).toBe(
      "edit_existing_file did not change src/app.ts: the apply step failed. The edit could not be shown as a diff. Nothing was written.\nThis does not depend on the edit's text: the editor could not open src/app.ts for it, so another write of src/app.ts is likely to fail the same way. Tell the person that src/app.ts could not be opened for editing.",
    );
    // No model to merge with: say what failed and do not coach another tool
    expect(
      editFailureResult({
        tool: "edit_existing_file",
        file: FILE,
        cause: "apply-failed",
        notApplied: EditNotAppliedReason.NoApplyModel,
      }),
    ).toBe(
      "edit_existing_file did not change src/app.ts: the apply step failed. No model is available to apply the edit: none has the apply or chat role, or the config did not load. Nothing was written.\nedit_existing_file needs a model to merge the change, and none is available. Do not send this call again. Tell the person that the edit could not be applied.",
    );
    expect(
      editFailureResult({
        tool: "single_find_and_replace",
        file: FILE,
        cause: "apply-failed",
        notApplied: EditNotAppliedReason.NoApplyModel,
      }),
    ).toMatch(/Nothing was written\.\nDo not send this call again\./);
  });

  it("the arguments are not a valid edit", () => {
    expect(
      editFailureResult({
        tool: "single_find_and_replace",
        file: FILE,
        cause: editFailureCauseOf(
          ContinueErrorReason.FindAndReplaceIdenticalOldAndNewStrings,
        ),
        detail: "old_string and new_string must be different",
      }),
    ).toBe(
      "single_find_and_replace did not change src/app.ts: the arguments are not a valid edit.\nold_string and new_string must be different.\nsrc/app.ts is unchanged. Change the argument named above.",
    );
    // With the tool's shape attached, the step is to build from it
    expect(
      editFailureResult({
        tool: "multi_edit",
        file: FILE,
        cause: "invalid-arguments",
        detail: "edits is a number",
        usage: "multi_edit takes {...}",
      }),
    ).toMatch(
      /Build the next call from the shape and example below, with your own values: edits is a JSON array of objects, each with old_string and new_string\.\nmulti_edit takes \{\.\.\.\}$/,
    );
  });

  it("any other error before the apply gives its message and says the file is unchanged", () => {
    expect(
      editFailureResult({
        tool: "multi_edit",
        cause: editFailureCauseOf(ContinueErrorReason.Unknown),
        detail: "EACCES: permission denied, open 'x'",
      }),
    ).toBe(
      "multi_edit did not change the file.\nEACCES: permission denied, open 'x'.\nThe file is unchanged: multi_edit writes all of its edits or none.",
    );
  });
});

describe("every edit failure result", () => {
  const causes: EditFailureCause[] = [
    "not-found",
    "not-unique",
    "file-changed",
    "file-missing",
    "rejected",
    "invalid-arguments",
    "apply-failed",
    "other",
  ];
  const failures: EditFailure[] = [
    ...causes.flatMap((cause) => [
      { tool: "multi_edit", file: FILE, cause, detail: "the detail" },
      { tool: "edit_existing_file", cause },
    ]),
    ...Object.values(EditNotAppliedReason).map((notApplied) => ({
      tool: "edit_existing_file",
      file: FILE,
      cause: "apply-failed" as const,
      notApplied,
    })),
    {
      tool: "single_find_and_replace",
      file: FILE,
      cause: "apply-failed" as const,
      fileState: "unchanged" as const,
    },
    {
      tool: "edit_existing_file",
      file: FILE,
      cause: "apply-failed" as const,
      fileState: "partly-changed" as const,
    },
  ];

  it.each(failures)("$tool $cause $notApplied", (failure) => {
    const text = editFailureResult(failure);
    expect(text).toContain(failure.tool);
    expect(text).toContain(failure.file ?? "the file");
    // Says a cause, never the bare line
    expect(text).not.toMatch(/^Failed to edit/);
    expect(text.length).toBeGreaterThan(`Failed to edit ${FILE}`.length);
    // The wording rules
    expect(text).not.toMatch(/please|sorry|!/i);
    // Not a refusal: the stuck detector must not count it as one
    expect(isBlocked({ tool: failure.tool, result: text, error: true })).toBe(
      false,
    );
  });
});

describe("a first apply failure of edit_existing_file", () => {
  it.each([
    { fileState: "unchanged" as const },
    { notApplied: EditNotAppliedReason.NoApplyModel },
  ])("does not coach another tool or a rewrite", (failure) => {
    const result = editFailureResult({
      tool: "edit_existing_file",
      file: "src/a.ts",
      cause: "apply-failed",
      ...failure,
    });

    expect(result).toContain(
      "edit_existing_file did not change src/a.ts: the apply step failed",
    );
    expect(result).not.toContain("single_find_and_replace");
    expect(result).not.toMatch(/small rewrite|make the change with/i);
    expect(result).toContain(
      "Tell the person that the edit could not be applied",
    );
  });
});

describe("an apply failure does not coach another write of the same file", () => {
  it.each([
    { notApplied: EditNotAppliedReason.NoEditor },
    { notApplied: EditNotAppliedReason.NoDiffView },
    { fileState: "unchanged" as const },
    { fileState: "partly-changed" as const },
    { detail: "Connection refused" },
  ])("$notApplied $fileState $detail", (failure) => {
    for (const tool of [
      "edit_existing_file",
      "single_find_and_replace",
      "multi_edit",
    ]) {
      const result = editFailureResult({
        tool,
        file: FILE,
        cause: "apply-failed",
        ...failure,
      });
      expect(result).not.toContain("create_new_file");
      expect(result).not.toMatch(
        /make only what is still missing|restore what was lost|as a new edit built from that output/,
      );
      expect(result).toMatch(/Tell the person/);
    }
  });

  it("a file that does not exist may still name create_new_file", () => {
    expect(
      editFailureResult({
        tool: "multi_edit",
        file: FILE,
        cause: "file-missing",
      }),
    ).toContain("to make a new file, use create_new_file");
  });
});
