// File name: gitTools.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の git ツール群（`git_*`）を CLI から使う薄いラッパ。
 *
 * 実装は全て `core/tools/implementations/git*.ts`（ref 検証・書き込みガード・エラー翻訳は
 * core 側の一貫した規則を使う）。CLI 側は名前・説明・承認ポリシーだけを担当する。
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
      description:
        "作業ツリーの状態(ブランチ・変更・未追跡ファイル)を git から取得します。",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitLog,
      impl: gitLogImpl,
      name: "GitLog",
      description:
        "コミット履歴を取得します。ref・limit・filepath で絞り込めます。",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitDiff,
      impl: gitDiffImpl,
      name: "GitDiff",
      description:
        "指定 ref(既定 HEAD)と作業ツリーの差分を取得します。staged:true でステージ済みも見ます。",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitShow,
      impl: gitShowImpl,
      name: "GitShow",
      description:
        "コミット済み ref のファイル内容を読みます。diff や commit 詳細の表示には使えません。",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitBranch,
      impl: gitBranchImpl,
      name: "GitBranch",
      description:
        "ブランチ一覧と現在のブランチを取得します。all:true でリモート追跡も込み。",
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
      description:
        "ブランチを切り替えます。create:true で新しいブランチを作成します。未コミット変更が妨げる場合は停止します。",
      preview: (args) =>
        `切り替え予定: ${String(args.ref)}${args.create === true ? " (新規作成)" : ""}`,
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitCommit,
      impl: gitCommitImpl,
      name: "GitCommit",
      description:
        "変更をコミットします。paths 省略時は追跡済み変更のみステージします。",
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
      description:
        "リモートから取得して統合します。統合方法は mode(ff-only/merge/rebase)で指定します。",
      ide,
    }),
    createCoreBackedTool({
      coreTool: coreGitPush,
      impl: gitPushImpl,
      name: "GitPush",
      description:
        "コミットをリモートへ送信します。dryRun:true は送信せず結果だけ確認します。",
      ide,
    }),
  ];
}

export const gitReadCliTools = buildGitReadTools();
export const gitWriteCliTools = buildGitWriteTools();
