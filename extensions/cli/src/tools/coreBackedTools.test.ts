// File name: coreBackedTools.test.ts
// © 2026 Schwarzemona All rights reserved.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import { CliIde } from "../coreBridge/cliIde.js";
import {
  getDefaultToolPolicies,
  PLAN_MODE_POLICIES,
} from "../permissions/defaultPolicies.js";

import { ALL_BUILT_IN_TOOLS } from "./allBuiltIns.js";
import { buildCountLinesTool } from "./countLines.js";
import { buildCreateDirTool } from "./createDir.js";
import { buildGetDateTool } from "./getDate.js";
import { buildGlobTool } from "./glob.js";
import { buildGrepFileTool } from "./grepFile.js";
import { buildMoveFileTool } from "./moveFile.js";
import { buildReadGrepFileTool } from "./readGrepFile.js";
import { buildReadRangeTool } from "./readRange.js";
import { buildReadTailTool } from "./readTail.js";
import { buildRemoveFileTool } from "./removeFile.js";

// Glob は ripgrep 依存のため、capability でスキップする（ADR 032）
function canRunRipgrep(): boolean {
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasRipgrep = canRunRipgrep();

const workspaceDir = path.join(
  os.tmpdir(),
  `coreBackedToolsTest-${process.env.VITEST_POOL_ID ?? "0"}`,
);

function rel(...parts: string[]): string {
  return parts.join("/");
}

beforeEach(() => {
  fs.rmSync(workspaceDir, { recursive: true, force: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, "a.txt"),
    "line1\nline2\nline3\nline4\n",
  );
  fs.writeFileSync(path.join(workspaceDir, "b.log"), "l1\nl2\nl3");
});

afterAll(() => {
  fs.rmSync(workspaceDir, { recursive: true, force: true });
});

describe("core-backed CLI tools", () => {
  const ide = new CliIde(workspaceDir);

  describe("ReadRange", () => {
    const tool = buildReadRangeTool(ide);

    it("reads a 1-based inclusive line range through the core impl", async () => {
      const output = await tool.run({
        filepath: "a.txt",
        startLine: 2,
        endLine: 3,
      });
      expect(output).toBe("[a.txt (2-3)]\nline2\nline3");
    });

    it("rejects an inverted range with the core error reason", async () => {
      await expect(
        tool.run({ filepath: "a.txt", startLine: 5, endLine: 2 }),
      ).rejects.toThrow(ContinueError);
    });

    it("advertises the call in preprocess", async () => {
      const pre = await tool.preprocess?.({
        filepath: "a.txt",
        startLine: 1,
        endLine: 2,
      });
      expect(pre?.preview?.[0]?.content).toBe("読み込み予定: a.txt (1-2行目)");
      expect(pre?.args).toEqual({
        filepath: "a.txt",
        startLine: 1,
        endLine: 2,
      });
    });
  });

  describe("CountLines", () => {
    const tool = buildCountLinesTool(ide);

    it("returns the line count produced by the core impl", async () => {
      const output = await tool.run({ filepath: "a.txt" });
      expect(output).toBe("[ファイル行数]\n5");
    });

    it("fails for a missing file", async () => {
      await expect(tool.run({ filepath: "missing.txt" })).rejects.toThrow(
        ContinueError,
      );
    });
  });

  describe("GetDate", () => {
    const tool = buildGetDateTool(ide);

    it("returns the current local time in ISO 8601 from the core impl", async () => {
      const output = await tool.run({});
      expect(output).toMatch(
        /\[現在の日時\]\n\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2} \(.+\)/,
      );
      // 出力されたタイムスタンプは今この瞬間を指している
      const stamp = output.match(
        /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/,
      )?.[0];
      expect(Math.abs(Date.parse(stamp ?? "") - Date.now())).toBeLessThan(
        60_000,
      );
    });

    it("advertises the call in preprocess", async () => {
      const pre = await tool.preprocess?.({});
      expect(pre?.preview?.[0]?.content).toBe("現在の日時を取得予定");
    });
  });

  describe("CreateDir", () => {
    const tool = buildCreateDirTool(ide);

    it("creates a directory inside the workspace", async () => {
      // core の createDirectory は非再帰(vscode の workspace.fs.createDirectory と同じ)。
      // 親ディレクトリの作成は呼び出し側の責務であるため、ここで用意する。
      fs.mkdirSync(path.join(workspaceDir, "sub"));
      const output = await tool.run({ dirpath: rel("sub", "nested") });
      expect(output).toBe("[フォルダ作成]\nディレクトリの作成に成功しました");
      expect(
        fs.statSync(path.join(workspaceDir, "sub", "nested")).isDirectory(),
      ).toBe(true);
    });

    it("does not create missing parent directories", async () => {
      await expect(
        tool.run({ dirpath: rel("absent", "nested") }),
      ).rejects.toThrow(/ENOENT/);
    });

    it("refuses an existing path", async () => {
      fs.mkdirSync(path.join(workspaceDir, "dupe"));
      await expect(tool.run({ dirpath: "dupe" })).rejects.toMatchObject({
        reason: ContinueErrorReason.FileAlreadyExists,
      });
    });
  });

  describe("RemoveFile", () => {
    const tool = buildRemoveFileTool(ide);

    it("removes a file", async () => {
      const output = await tool.run({ filepath: "a.txt" });
      expect(output).toBe("[ファイル削除]\nファイルの削除に成功しました");
      expect(fs.existsSync(path.join(workspaceDir, "a.txt"))).toBe(false);
    });

    it("refuses directories", async () => {
      fs.mkdirSync(path.join(workspaceDir, "folder"));
      await expect(tool.run({ filepath: "folder" })).rejects.toThrow(
        /ディレクトリ/,
      );
    });
  });

  describe("MoveFile", () => {
    const tool = buildMoveFileTool(ide);

    it("moves a file into an existing directory", async () => {
      fs.mkdirSync(path.join(workspaceDir, "moved"));
      const output = await tool.run({
        from: "a.txt",
        to: rel("moved", "b.txt"),
      });
      expect(output).toBe("[ファイル移動]\n移動に成功しました");
      expect(fs.existsSync(path.join(workspaceDir, "a.txt"))).toBe(false);
      expect(fs.existsSync(path.join(workspaceDir, "moved", "b.txt"))).toBe(
        true,
      );
    });

    it("refuses to overwrite an existing destination", async () => {
      fs.writeFileSync(path.join(workspaceDir, "target.txt"), "existing");
      await expect(
        tool.run({ from: "a.txt", to: "target.txt" }),
      ).rejects.toThrow(ContinueError);
      expect(fs.existsSync(path.join(workspaceDir, "a.txt"))).toBe(true);
    });
  });

  describe("ReadTail", () => {
    const tool = buildReadTailTool(ide);

    it("returns the last lines with a line-range header", async () => {
      const output = await tool.run({ filepath: "b.log", lines: 2 });
      expect(output).toBe("[b.log (2-3)]\nl2\nl3");
    });

    it("rejects a non-positive line count", async () => {
      await expect(tool.run({ filepath: "b.log", lines: 0 })).rejects.toThrow(
        ContinueError,
      );
    });
  });

  describe("GrepFile", () => {
    const tool = buildGrepFileTool(ide);

    it("returns matching line numbers", async () => {
      const output = await tool.run({
        filepath: "a.txt",
        pattern: "line[23]",
      });
      expect(output).toBe("[検索結果]\n2\n3");
    });

    it("reports a disabled regex without throwing", async () => {
      const output = await tool.run({ filepath: "a.txt", pattern: "([" });
      expect(output).toContain("無効な正規表現パターン");
    });
  });

  describe("ReadGrepFile", () => {
    const tool = buildReadGrepFileTool(ide);

    it("returns matching lines prefixed with their numbers", async () => {
      const output = await tool.run({
        filepath: "a.txt",
        pattern: "^line3$",
      });
      expect(output).toBe("[検索結果]\n3: line3");
    });

    it("reports no matches", async () => {
      const output = await tool.run({
        filepath: "a.txt",
        pattern: "absent-token",
      });
      expect(output).toContain("一致する項目が見つかりませんでした");
    });
  });

  describe("Glob", () => {
    const tool = buildGlobTool(ide);

    it.runIf(hasRipgrep)("lists files matching a glob pattern", async () => {
      const output = await tool.run({ pattern: "*.log" });
      expect(output).toContain("b.log");
      expect(output).not.toContain("a.txt");
    });

    it.runIf(!hasRipgrep)("surfaces the ripgrep requirement", async () => {
      await expect(tool.run({ pattern: "*.log" })).rejects.toThrow(/ripgrep/);
    });
  });

  it("registers every core-backed tool in ALL_BUILT_IN_TOOLS with a policy", () => {
    const coreBackedNames = [
      "ReadRange",
      "CountLines",
      "ReadTail",
      "GrepFile",
      "ReadGrepFile",
      "GetDate",
      "Search",
      "CheckBackgroundJob",
      "Glob",
      "CreateDir",
      "RemoveFile",
      "MoveFile",
      "GitStatus",
      "GitLog",
      "GitDiff",
      "GitShow",
      "GitBranch",
      "GitCheckout",
      "GitCommit",
      "GitPull",
      "GitPush",
      "RequestRule",
    ];
    const registeredNames = new Set(
      ALL_BUILT_IN_TOOLS.filter((tool) =>
        coreBackedNames.includes(tool.name),
      ).map((tool) => tool.name),
    );
    expect(registeredNames.size).toBe(coreBackedNames.length);

    const defaultPermissions = new Map(
      getDefaultToolPolicies(false).map((policy) => [
        policy.tool,
        policy.permission,
      ]),
    );
    const planPermissions = new Map(
      PLAN_MODE_POLICIES.map((policy) => [policy.tool, policy.permission]),
    );
    for (const name of coreBackedNames) {
      expect(defaultPermissions.get(name)).toBeDefined();
      expect(planPermissions.get(name)).toBeDefined();
    }
    // 書き込み系は通常モードで承認、plan モードで除外
    for (const name of [
      "CreateDir",
      "RemoveFile",
      "MoveFile",
      "GitCommit",
      "GitPush",
    ]) {
      expect(defaultPermissions.get(name)).toBe("ask");
      expect(planPermissions.get(name)).toBe("exclude");
    }
    // 読み取り系は両モードで自動承認
    for (const name of [
      "ReadRange",
      "ReadTail",
      "GrepFile",
      "Search",
      "CheckBackgroundJob",
      "GitStatus",
      "RequestRule",
      "GetDate",
    ]) {
      expect(defaultPermissions.get(name)).toBe("allow");
      expect(planPermissions.get(name)).toBe("allow");
    }
  });

  it("marks the bridged tools as built-in and read-only per core definition", () => {
    expect(buildReadRangeTool(ide).readonly).toBe(true);
    expect(buildCountLinesTool(ide).readonly).toBe(true);
    expect(buildReadTailTool(ide).readonly).toBe(true);
    expect(buildGrepFileTool(ide).readonly).toBe(true);
    expect(buildReadGrepFileTool(ide).readonly).toBe(true);
    expect(buildGetDateTool(ide).readonly).toBe(true);
    expect(buildGlobTool(ide).readonly).toBe(true);
    expect(buildCreateDirTool(ide).readonly).toBe(false);
    expect(buildRemoveFileTool(ide).readonly).toBe(false);
    expect(buildMoveFileTool(ide).readonly).toBe(false);
    for (const tool of [
      buildReadRangeTool(ide),
      buildCountLinesTool(ide),
      buildReadTailTool(ide),
      buildGrepFileTool(ide),
      buildReadGrepFileTool(ide),
      buildGlobTool(ide),
      buildCreateDirTool(ide),
      buildRemoveFileTool(ide),
      buildMoveFileTool(ide),
    ]) {
      expect(tool.isBuiltIn).toBe(true);
    }
  });
});
