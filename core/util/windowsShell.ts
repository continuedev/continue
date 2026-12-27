// File name: windowsShell.ts
// © 2026 Schwarzemona All rights reserved.
import fs from "node:fs";
import path from "node:path";

// Windows で使うシェルの候補。PowerShell 7 未導入の環境では
// Windows PowerShell 5.1 へ落ちる。cmd.exe は構文が乖離するため含めない。
// 上流は powershell.exe 一択で、pwsh を優先するのは fork の変更（a5c66c58a）。
const WINDOWS_SHELL_CANDIDATES = ["pwsh.exe", "powershell.exe"];

// 候補がどれも在しない場合の既定値。upstream（Continue本来）と同じ Windows PowerShell。
// pwsh.exe を返しても PowerShell 7 未導入環境では起動失敗になるだけで救えない。
export const DEFAULT_WINDOWS_SHELL = "powershell.exe";

// Windows PowerShell は既定 PATH 以外に SystemRoot 固定位置でも見つかる。
const WINDOWS_POWERSHELL_SUBPATH = path.join(
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

function findShellFileInPath(
  fileName: string,
  pathValue: string | undefined,
): string | undefined {
  if (!pathValue) {
    return undefined;
  }
  return pathValue
    .split(path.delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0)
    .map((dir) => path.join(dir, fileName))
    .find((candidate) => fs.existsSync(candidate));
}

// 候補順を保ったまま PATH 上の絶対パスを探す
function findShellInPath(pathValue: string | undefined): string | undefined {
  return WINDOWS_SHELL_CANDIDATES.map((fileName) =>
    findShellFileInPath(fileName, pathValue),
  ).find((found) => found !== undefined);
}

function findPowerShellInSystemRoot(): string | undefined {
  const systemRoot = process.env.SystemRoot ?? process.env.windir;
  if (!systemRoot) {
    return undefined;
  }
  const candidate = path.join(systemRoot, WINDOWS_POWERSHELL_SUBPATH);
  return fs.existsSync(candidate) ? candidate : undefined;
}

let cachedShell: string | undefined;

/**
 * Windows で起動すべきシェルを返す。
 * 解決できた場合は spawn へ渡せる絶対パス、何も見つからなければ pwsh.exe。
 * PATH 走査は1度だけ行い、以降はキャッシュを返す。
 */
export function resolveWindowsShell(): string {
  cachedShell ??=
    findShellInPath(process.env.PATH) ??
    findPowerShellInSystemRoot() ??
    DEFAULT_WINDOWS_SHELL;
  return cachedShell;
}

/** 説明文などの表示用にシェル名だけ返す（フルパスを晒さないため） */
export function getWindowsShellLabel(): string {
  return path.basename(resolveWindowsShell());
}

/** テスト用フック。キャッシュを破棄して次回に再解決させる */
export function resetWindowsShellCache(): void {
  cachedShell = undefined;
}
