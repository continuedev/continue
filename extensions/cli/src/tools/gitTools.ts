// File name: gitTools.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の git ツール群（`git_*`）を CLI から使う薄いラッパ。
 *
 * 実装は全て `core/tools/implementations/git*.ts`（ref 検証・書き込みガード・エラー翻訳は
 * core 側の一貫した規則を使う）。CLI 側は名前と承認ポリシーだけを担当し、
 * description は core 定義をそのまま使う。
 */
import { execSync } from "node:child_process";

import { gitBranchTool as coreGitBranch } from "core/tools/definitions/gitBranch.js";
import { gitCheckoutTool as coreGitCheckout } from "core/tools/definitions/gitCheckout.js";
import { gitCommitTool as coreGitCommit } from "core/tools/definitions/gitCommit.js";
import { gitDiffTool as coreGitDiff } from "core/tools/definitions/gitDiff.js";
import { gitLogTool as coreGitLog } from "core/tools/definitions/gitLog.js";
import { gitPullTool as coreGitPull } from "core/tools/definitions/gitPull.js";
import { gitPushTool as coreGitPush } from "core/tools/definitions/gitPush.js";
import { gitShowTool as coreGitShow } from "core/tools/definitions/gitShow.js";
import { gitStatusTool as coreGitStatus } from "core/tools/definitions/gitStatus.js";
import { gitBranchImpl } from "core/tools/implementations/gitBranch.js";
import { gitCheckoutImpl } from "core/tools/implementations/gitCheckout.js";
import { gitCommitImpl } from "core/tools/implementations/gitCommit.js";
import { gitDiffImpl } from "core/tools/implementations/gitDiff.js";
import { gitLogImpl } from "core/tools/implementations/gitLog.js";
import { gitPullImpl } from "core/tools/implementations/gitPull.js";
import { gitPushImpl } from "core/tools/implementations/gitPush.js";
import { gitShowImpl } from "core/tools/implementations/gitShow.js";
import { gitStatusImpl } from "core/tools/implementations/gitStatus.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

/** git ツールを出すかの capability 判定（systemMessage.ts の isGitRepo と同じ照会方法） */
export function isGitWorkspace(dir: string = process.cwd()): boolean {
  try {
    execSync("git rev-parse --is-inside-work-tree", {
      cwd: dir,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/** 読み取り系の git ツール（既定で自動承認） */
export function buildGitReadTools(ide?: CliIde): Tool[] {
  return [
    createCoreBackedTool({
      coreTool: coreGitStatus,
      impl: gitStatusImpl,
      name: "GitStatus",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitLog,
      impl: gitLogImpl,
      name: "GitLog",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitDiff,
      impl: gitDiffImpl,
      name: "GitDiff",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitShow,
      impl: gitShowImpl,
      name: "GitShow",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitBranch,
      impl: gitBranchImpl,
      name: "GitBranch",
      ide,
    }),
  ];
}

/** 書き込み系の git ツール（既定で承認が必要。core 側に停止条件のガードがある） */
export function buildGitWriteTools(ide?: CliIde): Tool[] {
  return [
    createCoreBackedTool({
      coreTool: coreGitCheckout,
      impl: gitCheckoutImpl,
      name: "GitCheckout",
      preview: (args) =>
        `切り替え予定: ${String(args.ref)}${args.create === true ? " (新規作成)" : ""}`,
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitCommit,
      impl: gitCommitImpl,
      name: "GitCommit",
      preview: (args) => {
        const message = typeof args.message === "string" ? args.message : "";
        const subject = message.split("\n")[0] ?? "";
        return `コミット予定: ${subject}`;
      },
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitPull,
      impl: gitPullImpl,
      name: "GitPull",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitPush,
      impl: gitPushImpl,
      name: "GitPush",
      ide,
    }),
  ];
}

export const gitReadCliTools = buildGitReadTools();
export const gitWriteCliTools = buildGitWriteTools();
