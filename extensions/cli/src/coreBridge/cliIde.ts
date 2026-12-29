// File name: cliIde.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI 版の `IDE` 実装。
 *
 * core の `FileSystemIde`（`core/util/filesystem.ts`）を土台に、CLI で必要になる
 * 行範囲読み・git 情報・ripgrep 検索だけを補完する。core のツール実装
 * （`core/tools/implementations/*`）は `extras.ide` 経由でこれらのメソッドを呼ぶため、
 * このクラスを作ると core ツールの多くが CLI でそのまま動く。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { IdeInfo, Range } from "core/index.js";
import { defaultSearchIgnoreGlobs } from "core/indexing/ignore.js";
import FileSystemIde from "core/util/filesystem.js";
import { localPathOrUriToPath } from "core/util/pathToUri.js";
import { isLiteralQuery } from "core/util/regexValidator.js";

import { runRipgrep } from "./ripgrep.js";

/** 入力されたディレクトリを file:// URI に揃える（既に URI のまま渡すことも許す） */
function toWorkspaceUri(dir: string): string {
  if (dir.startsWith("file://")) {
    return dir;
  }
  return pathToFileURL(dir).href;
}

export class CliIde extends FileSystemIde {
  private readonly workspaceUri: string;

  constructor(workspaceDir: string = process.cwd()) {
    const uri = toWorkspaceUri(workspaceDir);
    super(uri);
    this.workspaceUri = uri;
  }

  getWorkspaceDirs(): Promise<string[]> {
    return Promise.resolve([this.workspaceUri]);
  }

  /** core の run_terminal_command がローカル spawn 分支へ進むようにする。 */
  getIdeInfo(): Promise<IdeInfo> {
    return Promise.resolve({
      ideType: "vscode",
      name: "Continue CLI",
      version: "0.1",
      remoteName: "local",
      extensionVersion: "na",
      isPrerelease: false,
    });
  }

  /** ワークスペースルートのローカル絶対パス（ripgrep の cwd など URI を受け取らない場所用） */
  getWorkspaceLocalPath(): string {
    return localPathOrUriToPath(this.workspaceUri);
  }

  /** core の create_new_file 相当で親ディレクトリ作成を許容する。 */
  async writeFile(fileUri: string, contents: string): Promise<void> {
    const localPath = fileURLToPath(fileUri);
    await fs.promises.mkdir(path.dirname(localPath), { recursive: true });
    await fs.promises.writeFile(localPath, contents, "utf8");
  }

  /** core は 0 始まり・終端行を含む range で呼ぶ（readFileRange 参照） */
  async readRangeInFile(fileUri: string, range: Range): Promise<string> {
    const content = await this.readFile(fileUri);
    const lines = content.split(/\r?\n/);
    const start = Math.max(0, range.start.line);
    const end = Math.min(lines.length, Math.max(start, range.end.line + 1));
    return lines.slice(start, end).join("\n");
  }

  async getGitRootPath(dir: string): Promise<string | undefined> {
    const localDir = localPathOrUriToPath(dir);
    try {
      const [stdout] = await this.subprocess(
        "git --no-pager rev-parse --show-toplevel",
        localDir,
      );
      const root = stdout.trim().replace(/\\/g, "/").replace(/\/+$/, "");
      return root ? pathToFileURL(root).href : undefined;
    } catch {
      // リポジトリ外は undefined（core 側が「gitリポジトリが見つかりません」へ変換する）
      return undefined;
    }
  }

  async getBranch(dir: string): Promise<string> {
    const localDir = localPathOrUriToPath(dir);
    try {
      const [stdout] = await this.subprocess(
        "git --no-pager rev-parse --abbrev-ref HEAD",
        localDir,
      );
      return stdout.trim();
    } catch {
      return "";
    }
  }

  /**
   * VsCodeIde.getSearchResults と同じ旗立て（`-i -l -e <query> .`）でファイル一覧を返す。
   * 戻り値の各行は `./` 始まり。core の `formatGrepSearchResults` がこの形を前提にする。
   */
  async getSearchResults(
    query: string,
    maxResults?: number,
    dirUri?: string,
  ): Promise<string> {
    const dirPath = localPathOrUriToPath(dirUri ?? this.workspaceUri);
    const useFixedStrings = isLiteralQuery(query);

    const raw = await runRipgrep(
      dirPath,
      [
        "-i",
        "-l",
        ...defaultSearchIgnoreGlobs.flatMap((glob) => ["--glob", glob]),
        ...(useFixedStrings ? ["--fixed-strings"] : []),
        "-e",
        query,
        ".",
      ],
      // -l は一致1件=1行なので、必要行数に達した時点で kill する
      { killAfterLines: maxResults },
    );

    const allResults: string[] = [];
    const seen = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith("./") && !line.startsWith(".\\")) {
        continue;
      }
      if (seen.has(line)) {
        continue;
      }
      seen.add(line);
      allResults.push(line);
      if (maxResults && allResults.length === maxResults) {
        break;
      }
    }
    return allResults.join("\n");
  }

  /** VsCodeIde.getFileResults と同じ旗立て（`--files --iglob <pattern>`）でファイル一覧を返す */
  async getFileResults(
    globPattern: string,
    maxResults?: number,
    dirUri?: string,
  ): Promise<string[]> {
    const dirPath = localPathOrUriToPath(dirUri ?? this.workspaceUri);
    const raw = await runRipgrep(dirPath, [
      "--files",
      "--iglob",
      globPattern,
      ...defaultSearchIgnoreGlobs.flatMap((glob) => ["--glob", glob]),
    ]);

    const results = raw.split(/\r?\n/).filter((line) => line.length > 0);
    return maxResults ? results.slice(0, maxResults) : results;
  }
}

let sharedCliIde: CliIde | undefined;

/** セッション内で共有する CliIde（ワークスペースは起動時の cwd） */
export function getCliIde(): CliIde {
  sharedCliIde ??= new CliIde(process.cwd());
  return sharedCliIde;
}
