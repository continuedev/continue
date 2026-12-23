import fs from "node:fs";
import path from "node:path";

// @ts-ignore no typings available
import { diff as myersDiff } from "myers-diff";
import { DiffLine, ILLM } from "../..";
import { myersDiff as continueMyersDiff } from "../../diff/myers";
import { dedent } from "../../util";
import { applyCodeBlock } from "./applyCodeBlock";
import { deterministicApplyLazyEdit } from "./deterministic";

const UNIFIED_DIFF_SYMBOLS = {
  same: "",
  new: "+",
  old: "-",
};

async function collectDiffs(
  oldFile: string,
  newFile: string,
  filename: string,
): Promise<{ ourDiffs: DiffLine[]; myersDiffs: any }> {
  const ourDiffs: DiffLine[] = [];

  for (const diffLine of (await deterministicApplyLazyEdit({
    oldFile,
    newLazyFile: newFile,
    filename,
  })) ?? []) {
    ourDiffs.push(diffLine);
  }

  const myersDiffs = myersDiff(oldFile, newFile);

  return { ourDiffs, myersDiffs };
}

function displayDiff(diff: DiffLine[]) {
  return diff
    .map(({ type, line }) =>
      type === "same" ? line : `${UNIFIED_DIFF_SYMBOLS[type]} ${line}`,
    )
    .join("\n");
}

function normalizeDisplayedDiff(d: string): string {
  return d
    .split("\n")
    .map((line) => (line.trim() === "" ? "" : line))
    .join("\n");
}

async function expectDiff(file: string) {
  const testFilePath = path.join(
    __dirname,
    "edit",
    "lazy",
    "test-examples",
    file + ".diff",
  );
  const testFileContents = fs.readFileSync(testFilePath, "utf-8");
  const [oldFile, newFile, expectedDiff] = testFileContents
    .split("\n---\n")
    .map((s) => s.replace(/^\n+/, "").trimEnd());
  const { ourDiffs: streamDiffs } = await collectDiffs(oldFile, newFile, file);
  const displayedDiff = displayDiff(streamDiffs);

  if (!expectedDiff || expectedDiff.trim() === "") {
    console.log(
      "Expected diff was empty. Writing computed diff to the test file",
    );
    fs.writeFileSync(
      testFilePath,
      `${oldFile}\n\n---\n\n${newFile}\n\n---\n\n${displayDiff(
        continueMyersDiff(oldFile, newFile),
      )}`,
    );

    throw new Error("Expected diff is empty");
  }

  expect(normalizeDisplayedDiff(displayedDiff)).toEqual(
    normalizeDisplayedDiff(expectedDiff),
  );
}

function makeSourceLines(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `const value${i + 1} = ${i + 1};`,
  );
}

// 35 original lines removed and 55 added: added lines dilute the old
// 35 / (35 + 65 + 55) removal ratio below the 30% threshold.
function makeDilutedRewrite() {
  const lines = makeSourceLines(100);
  return {
    oldFile: lines.join("\n"),
    newLazyFile: [
      ...lines.slice(0, 65),
      ...Array.from(
        { length: 55 },
        (_, i) => `const added${i + 1} = ${i + 1};`,
      ),
    ].join("\n"),
  };
}

describe("deterministicApplyLazyEdit(", () => {
  test("rejects a destructive anchor-less rewrite whose additions dilute removals", async () => {
    const { oldFile, newLazyFile } = makeDilutedRewrite();

    const result = await deterministicApplyLazyEdit({
      oldFile,
      newLazyFile,
      filename: "test.js",
      onlyFullFileRewrite: true,
    });

    expect(result).toBeUndefined();
  });

  test("accepts a pure insertion without removals", async () => {
    const lines = makeSourceLines(100);
    const newLazyFile = [
      ...lines.slice(0, 50),
      ...Array.from(
        { length: 10 },
        (_, i) => `const inserted${i + 1} = ${i + 1};`,
      ),
      ...lines.slice(50),
    ].join("\n");

    const result = await deterministicApplyLazyEdit({
      oldFile: lines.join("\n"),
      newLazyFile,
      filename: "test.js",
      onlyFullFileRewrite: true,
    });

    expect(result).toBeDefined();
    expect(result!.filter((line) => line.type === "old")).toHaveLength(0);
    expect(result!.filter((line) => line.type === "new")).toHaveLength(10);
  });

  test("accepts an edit at the 30% removal boundary", async () => {
    const lines = makeSourceLines(100);
    const newLazyFile = [
      ...lines.slice(0, 70),
      ...Array.from(
        { length: 30 },
        (_, i) => `const replacement${i + 1} = ${i + 1};`,
      ),
    ].join("\n");

    const result = await deterministicApplyLazyEdit({
      oldFile: lines.join("\n"),
      newLazyFile,
      filename: "test.js",
      onlyFullFileRewrite: true,
    });

    expect(result).toBeDefined();
    expect(result!.filter((line) => line.type === "old")).toHaveLength(30);
    expect(result!.filter((line) => line.type === "new")).toHaveLength(30);
  });

  test("accepts a genuine small fix", async () => {
    const newFile = makeSourceLines(100);
    newFile[49] = "const value50 = 50; // fixed";

    const result = await deterministicApplyLazyEdit({
      oldFile: makeSourceLines(100).join("\n"),
      newLazyFile: newFile.join("\n"),
      filename: "test.js",
      onlyFullFileRewrite: true,
    });

    expect(result).toBeDefined();
    expect(result!.filter((line) => line.type === "new")).toHaveLength(1);
    expect(result!.filter((line) => line.type === "old")).toHaveLength(1);
  });

  test("no changes", async () => {
    const file = dedent`
        function test() {
            return 1;
        }

        function test2(a) {
            return a * 2;
        }
    `;

    const { ourDiffs: streamDiffs, myersDiffs } = await collectDiffs(
      file,
      file,
      "test.js",
    );

    expect(streamDiffs).toEqual(
      file.split("\n").map((line) => ({
        line,
        type: "same",
      })),
    );

    expect(myersDiffs).toEqual([]);
  });

  test("fastapi", async () => {
    await expectDiff("fastapi.py");
  });

  test("calculator exp", async () => {
    await expectDiff("calculator-exp.js");
  });

  test("calculator exp2", async () => {
    await expectDiff("calculator-exp2.js");
  });

  test("calculator comments", async () => {
    await expectDiff("calculator-comments.js");
  });

  test.skip("calculator docstrings", async () => {
    await expectDiff("calculator-docstrings.js");
  });

  test.skip("calculator stateless", async () => {
    await expectDiff("calculator-stateless.js");
  });

  test("top level same blocks", async () => {
    await expectDiff("top-level-same.js");
  });

  test.skip("gui add toggle", async () => {
    await expectDiff("gui.js");
  });

  test("rust calculator", async () => {
    await expectDiff("rust-calc-exp.rs");
  });

  test("no lazy blocks", async () => {
    await expectDiff("no-lazy.js");
  });

  test.skip("no lazy blocks in single top level class", async () => {
    await expectDiff("no-lazy-single-class.js");
  });

  test("should acknowledge jsx_expression lazy comments", async () => {
    await expectDiff("migration-page.tsx");
  });

  test.skip("should handle case where surrounding class is neglected, with lazy block surrounding", async () => {
    await expectDiff("calculator-class-neglected.js");
  });

  test("should handle case where surrounding class is neglected, without lazy block surrounding", async () => {
    await expectDiff("calculator-only-method.js");
  });

  test("applyCodeBlock falls back instead of instant-applying a destructive anchor-less rewrite", async () => {
    const { oldFile, newLazyFile } = makeDilutedRewrite();
    const result = await applyCodeBlock(
      oldFile,
      newLazyFile,
      "test.js",
      {} as ILLM,
      new AbortController(),
    );

    expect(result.isInstantApply).toBe(false);
  });
});
