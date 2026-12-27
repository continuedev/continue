import { describe, expect, it } from "vitest";
import { untitledDocument } from "./untitledDocument";

describe("untitledDocument", () => {
  it.each([
    ["ts", "typescript", "snippet.ts"],
    ["Python", "python", "snippet.py"],
    ["bash", "shellscript", "snippet.sh"],
    ["tsx", "typescriptreact", "snippet.tsx"],
    ["sql", "sql", "snippet.sql"],
    ["something-odd", "something-odd", "snippet.txt"],
  ])("opens a %s block as %s", (tag, languageId, name) => {
    expect(untitledDocument("x", tag)).toEqual({
      content: "x",
      languageId,
      name,
    });
  });

  // Names every object inherits are not entries of the tag table
  it.each([
    ["constructor", "snippet.constructor"],
    ["__proto__", "snippet.txt"],
  ])("opens a %s block", (tag, name) => {
    expect(untitledDocument("x", tag)).toEqual({
      content: "x",
      languageId: tag,
      name,
    });
  });

  it("opens a block with no tag as plain text", () => {
    expect(untitledDocument("x", null)).toMatchObject({
      languageId: "plaintext",
      name: "snippet.txt",
    });
  });

  it("uses the block's file name, without its folders", () => {
    expect(untitledDocument("x", "ts", "src\\deep/app.ts").name).toBe("app.ts");
  });
});
