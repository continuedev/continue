import { describe, expect, test, vi } from "vitest";
import { validateSingleEdit } from "../edit/searchAndReplace/findAndReplaceUtils";
import {
  executeFindAndReplace,
  executeMultiFindAndReplace,
} from "../edit/searchAndReplace/performReplace";
import { chatMessagesFromUnifiedHistory } from "../util/messageConversion";
import {
  LEAKED_CALL_NUDGE,
  finishItemNudge,
  presentPlanNudge,
} from "../util/turnEnd";
import { createNewFileImpl } from "./implementations/createNewFile";
import { readFileImpl } from "./implementations/readFile";
import { shellHintDecision } from "./permissions/shellHints";

/**
 * Wordings the model reads after something goes wrong, one test per point of
 * section 3 of plans/research/agent-guidance-review-2026-11-21.md. The test
 * name starts with the point's number so a change to a sentence names the
 * point it touches. The sentences are pinned in part, not whole: the part
 * that tells the model what to do next.
 */

vi.mock("../util/ideUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../util/ideUtils")>()),
  inferResolvedUriFromRelativePath: async (path: string) =>
    path === "missing.txt" ? undefined : `file:///w/${path}`,
  resolveInputPath: async (_ide: unknown, path: string) =>
    path === "missing.txt" ? undefined : { uri: `file:///w/${path}` },
}));

describe("3.1 shared wordings", () => {
  test("#5 a tool call written as text says nothing was run and what to do", () => {
    expect(LEAKED_CALL_NUDGE).toContain("so nothing was run");
    expect(LEAKED_CALL_NUDGE).toContain("Call the tool again");
  });

  test("#6 a loop item with no report is told which tool to call", () => {
    const text = finishItemNudge("finish_item");
    expect(text).toContain("You ended without reporting.");
    expect(text).toContain("Call finish_item now");
  });

  test("#7 a re-plan with no plan is told the call must be made, not written", () => {
    const text = presentPlanNudge("present_plan");
    expect(text).toContain("You ended without presenting the plan.");
    expect(text).toContain("Call present_plan now");
    expect(text).toContain("Writing the call out as text does not count");
  });

  test("#15 a command the shell cannot parse is refused with the fix, never a resend", () => {
    const decision = shellHintDecision(
      "cd D:\\code\\gta6 && python -m pytest -q",
      "powershell",
    );
    expect(decision?.certain).toBe(true);
    expect(decision?.reason).toMatch(
      /^The command was not run: .* cannot parse it\./,
    );
    expect(decision?.reason).toContain("Instead:");
    expect(decision?.reason).toMatch(
      /The same text fails the same way: change it as the Instead says, or write it to a script file and run that file\.$/,
    );
  });

  test("#19 an old string found twice names the count and both ways out", () => {
    const file = "a = 1\nb = 2\na = 1\n";
    expect(() =>
      executeFindAndReplace(file, "a = 1", "a = 3", false, 2, true),
    ).toThrow(
      /Edit at index 2: old_string "a = 1" appears 2 times in the file as edits 0 to 1 left it \(each edit applies to the text the one before it left\), at lines 1, 3\. Either provide a more specific string with surrounding context to make it unique, or use replace_all=true/,
    );
  });

  test("#19 the same wording comes out of a multi-edit", () => {
    expect(() =>
      executeMultiFindAndReplace("x\nx\n", [
        { old_string: "x", new_string: "y", replace_all: false },
      ] as any),
    ).toThrow(/appears 2 times in the file/);
  });

  test("#20 identical old and new strings are refused, with the edit's index in a multi-edit", () => {
    expect(() => validateSingleEdit("same", "same", undefined)).toThrow(
      "old_string and new_string must be different",
    );
    expect(() => validateSingleEdit("same", "same", undefined, 3)).toThrow(
      "edit at index 3: old_string and new_string must be different",
    );
  });

  test("#22 a call with no output is answered as cancelled when the request is built", () => {
    const { messages } = chatMessagesFromUnifiedHistory([
      {
        message: { role: "assistant", content: "", toolCalls: [] },
        contextItems: [],
        toolCallStates: [
          { toolCallId: "call-1", output: [] },
          { toolCallId: "call-2", output: [{ content: "done" }] },
        ],
      },
    ] as any);
    const results = messages.filter((m) => m.role === "tool");
    expect(results.map((m) => m.content)).toEqual(["Tool cancelled", "done"]);
  });
});

describe("3.2 IDE-only wordings produced in core", () => {
  const ide = {
    fileExists: async (uri: string) => uri === "file:///w/there.txt",
    getWorkspaceDirs: async () => ["file:///w"],
    readFile: async () => "x",
    writeFile: async () => {},
    openFile: async () => {},
    saveFile: async () => {},
  };
  const extras = { ide } as any;

  test("#35 creating over an existing file says how to replace or edit it", async () => {
    await expect(
      createNewFileImpl({ filepath: "there.txt", contents: "y" }, extras),
    ).rejects.toThrow(
      "File there.txt already exists, so nothing was written. To change part of it, use your find-and-replace edit tool (multi_edit or single_find_and_replace), which is preferred. To replace all of its content, set overwrite to true in the create_new_file call. Do not delete it with a terminal command first.",
    );
  });

  test("#36 creating outside the workspace says what to do instead", async () => {
    await expect(
      createNewFileImpl(
        { filepath: "/elsewhere/a.txt", contents: "y" },
        extras,
      ),
    ).rejects.toThrow(
      /is outside the workspace, and files outside it can't be written at this permission level\. Use a path relative to the workspace/,
    );
  });

  test("#37 reading a missing file says the file was not found", async () => {
    await expect(
      readFileImpl({ filepath: "missing.txt" }, extras),
    ).rejects.toThrow(
      'File "missing.txt" does not exist or is not accessible.',
    );
  });
});
