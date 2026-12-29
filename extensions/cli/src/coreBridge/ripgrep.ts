// File name: ripgrep.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI 版 ripgrep ランナー。
 *
 * `extensions/vscode/src/VsCodeIde.ts` の `runRipgrepQuery` と同じ契約
 * (cwd にディレクトリを取り、`./` 始まりの相対パス行を返す) を CLI で再現する。
 * 違いはバイナリ解決だけで、VS Code 拡張はバンドル済み `@vscode/ripgrep` を使うが、
 * CLI は PATH 上の `rg` を使う（`src/tools/searchCode.ts` の既存方針に合わせる）。
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";

/** ripgrep の exit code 1 は「一致なし」。core の grep_search は文字列で判定しないため文言を返す */
const NO_MATCH_MESSAGE =
  "一致が見つかりませんでした。.gitignoreで無視されるファイルと隠しファイル・機密ファイルは検索対象外です。";

/** kill 後に途中行が残っている場合、最後の未完了行を捨てる */
export function trimIncompleteLastLine(content: string): string {
  const lastNewline = content.lastIndexOf("\n");
  return lastNewline === -1 ? "" : content.slice(0, lastNewline);
}

export interface RunRipgrepOptions {
  /** この行数に達した時点でプロセスを kill する（ripgrep には全体件数上限フラグがないため） */
  killAfterLines?: number;
}

/**
 * @param dirPath 検索の cwd となる絶対パス（URI は渡さない）
 * @param args ripgrep への引数（パターンは `-e` で渡す）
 */
export async function runRipgrep(
  dirPath: string,
  args: string[],
  options: RunRipgrepOptions = {},
): Promise<string> {
  // ripgrep は cwd を検索するため、存在しない/ディレクトリでない cwd は
  // spawn ENOENT として誤解を招くエラーになる。先に判定する。
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(
      `dirPath は存在するディレクトリである必要があります: ${dirPath}`,
    );
  }

  const { killAfterLines } = options;
  const proc = spawn("rg", args, { cwd: dirPath });

  let output = "";
  let stderr = "";
  let killed = false;
  let lineCount = 0;

  proc.stdout.on("data", (data: Buffer) => {
    const chunk = data.toString();
    output += chunk;
    if (killAfterLines && !killed) {
      lineCount += (chunk.match(/\r?\n/g) ?? []).length;
      if (lineCount >= killAfterLines) {
        killed = true;
        proc.kill();
      }
    }
  });

  proc.stderr.on("data", (data: Buffer) => {
    stderr += data.toString();
  });

  return new Promise<string>((resolve, reject) => {
    proc.on("error", (error: Error) => {
      reject(
        new Error(
          `ripgrep (rg) を実行できませんでした。インストールと PATH を確認してください: ${error.message}`,
          { cause: error },
        ),
      );
    });

    proc.on("close", (code) => {
      const finalOutput = killed ? trimIncompleteLastLine(output) : output;
      if (killed || code === 0) {
        resolve(finalOutput);
        return;
      }
      if (code === 1) {
        resolve(NO_MATCH_MESSAGE);
        return;
      }
      // ripgrep は実際の失敗（regex parse error 等）を stderr へ書く
      reject(
        new Error(
          `ripgrep が終了コード ${code} で失敗しました: ${stderr.trim() || "stderr は空です"}`,
        ),
      );
    });
  });
}
