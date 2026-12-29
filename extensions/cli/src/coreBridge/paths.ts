// File name: paths.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI 側のツールが素の fs を使う際に、core ツールと同じパス解決・セキュリティ判定を
 * 受けられるようにする薄いヘルパー。
 *
 * 解決規則は core の `resolveInputPath` / `resolveFileUri` をそのまま使うため、
 * `file://` URI・絶対パス・`~`・ワークスペース相対（一意マッチ補完含む）が CLI でも通る。
 */
import * as fs from "node:fs";

import { resolveFileUri } from "core/tools/implementations/resolveFileUri.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { localPathOrUriToPath } from "core/util/pathToUri.js";
import { resolveInputPath } from "core/util/pathResolver.js";
import { getCleanUriPath } from "core/util/uri.js";

import type { CliIde } from "./cliIde.js";

export interface LocalTargetPath {
  /** fs 呼び出しに使える絶対パス（Windows はドライブ付き） */
  localPath: string;
  /** セキュリティ判定とユーザー表示に使う、URI を噛み砕いた表示用パス */
  displayPath: string;
}

/**
 * 既存の入力を絶対ローカルパスへ解決する。解決できない・実在しない場合は null。
 * core の `resolveInputPath` は絶対・~・file:// で存在確認を省くため、
 * fs を使う CLI 側ではここで実在確認を追加する（ripgrep の cwd エラーも防ぐ）。
 */
export async function resolveExistingLocalPath(
  ide: CliIde,
  inputPath: string,
): Promise<LocalTargetPath | null> {
  const resolved = await resolveInputPath(ide, inputPath);
  if (!resolved) {
    return null;
  }
  const localPath = localPathOrUriToPath(resolved.uri);
  if (!fs.existsSync(localPath)) {
    return null;
  }
  return { localPath, displayPath: resolved.displayPath };
}

/** 書き込み先など、未存在でも許される入力を絶対ローカルパスへ解決する */
export async function resolveWritableLocalPath(
  ide: CliIde,
  inputPath: string,
): Promise<LocalTargetPath> {
  const uri = await resolveFileUri(ide, inputPath);
  return {
    localPath: localPathOrUriToPath(uri),
    displayPath: getCleanUriPath(uri),
  };
}

/** core のツールと同じ文言で「解決できない」エラーを返す */
export function throwPathNotFound(inputPath: string): never {
  throw new ContinueError(
    ContinueErrorReason.FileNotFound,
    `ファイル「${inputPath}」は存在しないか、アクセスできません`,
  );
}
