// File name: argAliases.test.ts
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it } from "vitest";

import { normalizeLegacyToolArgs } from "./argAliases.js";
import { askQuestionTool } from "./askQuestion.js";
import { listFilesTool } from "./listFiles.js";
import { multiEditTool } from "./multiEdit.js";
import { editTool } from "./edit.js";
import { writeFileTool } from "./writeFile.js";

describe("normalizeLegacyToolArgs", () => {
  it("Write の旧名 content を contents へ正規化する", () => {
    const result = normalizeLegacyToolArgs("Write", {
      filepath: "a.txt",
      content: "hello",
    });
    expect(result).toEqual({ filepath: "a.txt", contents: "hello" });
  });

  it("Edit / MultiEdit の旧名 file_path を filepath へ正規化する", () => {
    expect(normalizeLegacyToolArgs("Edit", { file_path: "a.ts" })).toEqual({
      filepath: "a.ts",
    });
    expect(
      normalizeLegacyToolArgs("MultiEdit", { file_path: "a.ts", edits: [] }),
    ).toEqual({ filepath: "a.ts", edits: [] });
  });

  it("List の旧名 dirPath を dirpath へ正規化する", () => {
    expect(normalizeLegacyToolArgs("List", { dirPath: "src" })).toEqual({
      dirpath: "src",
    });
  });

  it("Skills の旧名 skill_name を skillName へ正規化する", () => {
    expect(normalizeLegacyToolArgs("Skills", { skill_name: "x" })).toEqual({
      skillName: "x",
    });
  });

  it("正式名が既にあれば旧名を無視する", () => {
    const result = normalizeLegacyToolArgs("Write", {
      contents: "new",
      content: "old",
    });
    expect(result).toEqual({ contents: "new" });
  });

  it("別ツールの引数名は変えない", () => {
    expect(normalizeLegacyToolArgs("Read", { file_path: "a.ts" })).toEqual({
      file_path: "a.ts",
    });
  });

  it("入力を破壊しない", () => {
    const input = { filepath: "a.txt", content: "hello" };
    normalizeLegacyToolArgs("Write", input);
    expect(input).toEqual({ filepath: "a.txt", content: "hello" });
  });

  it("undefined / null の args は空オブジェクトへ丸める", () => {
    expect(normalizeLegacyToolArgs("Write", undefined)).toEqual({});
    expect(normalizeLegacyToolArgs("Write", null)).toEqual({});
  });
});

describe("公開パラメータは core 定義準拠の正式名のみ露出する", () => {
  it("Write は contents を要求する", () => {
    expect(writeFileTool.parameters.required).toEqual(["filepath", "contents"]);
    expect(writeFileTool.parameters.properties.contents).toBeDefined();
    expect(writeFileTool.parameters.properties.content).toBeUndefined();
  });

  it("Edit は filepath を要求する", () => {
    expect(editTool.parameters.required?.[0]).toBe("filepath");
    expect(editTool.parameters.properties.filepath).toBeDefined();
    expect(editTool.parameters.properties.file_path).toBeUndefined();
  });

  it("MultiEdit は filepath を要求する", () => {
    expect(multiEditTool.parameters.required?.[0]).toBe("filepath");
    expect(multiEditTool.parameters.properties.filepath).toBeDefined();
    expect(multiEditTool.parameters.properties.file_path).toBeUndefined();
  });

  it("List は dirpath を要求する（全小連結、ADR 118）", () => {
    expect(listFilesTool.parameters.required).toEqual(["dirpath"]);
    expect(listFilesTool.parameters.properties.dirpath).toBeDefined();
    expect(listFilesTool.parameters.properties.dirPath).toBeUndefined();
  });

  it("AskQuestion は question のみ必須（options は任意）", () => {
    expect(askQuestionTool.parameters.required).toEqual(["question"]);
  });
});
