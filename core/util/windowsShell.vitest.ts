// File name: windowsShell.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  DEFAULT_WINDOWS_SHELL,
  getWindowsShellLabel,
  resetWindowsShellCache,
  resolveWindowsShell,
} from "./windowsShell";

// 解決は PATH 環境変数とファイルシステムの走査に依存するため、
// 検証では一時ディレクトリを PATH / SystemRoot として差し替える。
// 実シェルは起動しない。
const originalPath = process.env.PATH;
const originalSystemRoot = process.env.SystemRoot;
const originalWindir = process.env.windir;

const tempDirs: string[] = [];

function createBinDir(files: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "windowsShell-bin-"));
  tempDirs.push(dir);
  for (const file of files) {
    fs.writeFileSync(path.join(dir, file), "");
  }
  return dir;
}

function createSystemRootDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "windowsShell-root-"));
  tempDirs.push(dir);
  const shellDir = path.join(dir, "System32", "WindowsPowerShell", "v1.0");
  fs.mkdirSync(shellDir, { recursive: true });
  fs.writeFileSync(path.join(shellDir, "powershell.exe"), "");
  return dir;
}

beforeEach(() => {
  resetWindowsShellCache();
  delete process.env.SystemRoot;
  delete process.env.windir;
});

afterEach(() => {
  process.env.PATH = originalPath;
  process.env.SystemRoot = originalSystemRoot;
  process.env.windir = originalWindir;
  resetWindowsShellCache();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveWindowsShell returns the pwsh.exe path found in PATH", () => {
  const bin = createBinDir(["pwsh.exe", "powershell.exe"]);
  process.env.PATH = bin;

  expect(resolveWindowsShell()).toBe(path.join(bin, "pwsh.exe"));
});

test("resolveWindowsShell falls back to powershell.exe when pwsh.exe is absent", () => {
  const bin = createBinDir(["powershell.exe"]);
  process.env.PATH = bin;

  expect(resolveWindowsShell()).toBe(path.join(bin, "powershell.exe"));
});

test("resolveWindowsShell scans every PATH entry, not only the first", () => {
  const emptyBin = createBinDir([]);
  const bin = createBinDir(["powershell.exe"]);
  process.env.PATH = [emptyBin, bin].join(path.delimiter);

  expect(resolveWindowsShell()).toBe(path.join(bin, "powershell.exe"));
});

test("resolveWindowsShell uses the SystemRoot location when PATH has neither shell", () => {
  const emptyBin = createBinDir([]);
  const systemRoot = createSystemRootDir();
  process.env.PATH = emptyBin;
  process.env.SystemRoot = systemRoot;

  expect(resolveWindowsShell()).toBe(
    path.join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
  );
});

test("resolveWindowsShell returns powershell.exe when no shell is found anywhere", () => {
  process.env.PATH = createBinDir([]);

  expect(resolveWindowsShell()).toBe(DEFAULT_WINDOWS_SHELL);
});

test("resolveWindowsShell does not throw when PATH is unset", () => {
  delete process.env.PATH;

  expect(resolveWindowsShell()).toBe(DEFAULT_WINDOWS_SHELL);
});

test("resolveWindowsShell caches the first result until resetWindowsShellCache", () => {
  const pwshBin = createBinDir(["pwsh.exe"]);
  process.env.PATH = pwshBin;
  expect(resolveWindowsShell()).toBe(path.join(pwshBin, "pwsh.exe"));

  const powershellBin = createBinDir(["powershell.exe"]);
  process.env.PATH = powershellBin;
  expect(resolveWindowsShell()).toBe(path.join(pwshBin, "pwsh.exe"));

  resetWindowsShellCache();
  expect(resolveWindowsShell()).toBe(
    path.join(powershellBin, "powershell.exe"),
  );
});

test("getWindowsShellLabel returns only the file name of the resolved shell", () => {
  const bin = createBinDir(["powershell.exe"]);
  process.env.PATH = bin;

  expect(getWindowsShellLabel()).toBe("powershell.exe");
});
