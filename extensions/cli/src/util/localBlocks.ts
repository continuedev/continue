// File name: localBlocks.ts
// © 2026 Schwarzemona All rights reserved.
import * as fs from "node:fs";
import * as path from "node:path";

import { BLOCK_TYPES, PackageIdentifier } from "@continuedev/config-yaml";

import { env } from "../env.js";

import { formatError } from "./formatError.js";
import { logger } from "./logger.js";

const YAML_EXTENSIONS = [".yaml", ".yml"];

export interface LocalBlockOptions {
  /** workspace root to scan for `.continue/<blockType>` (defaults to process.cwd()) */
  cwd?: string;
  /** global continue directory (defaults to env.continueHome) */
  continueHome?: string;
}

/**
 * core(VS Code)側の `getAllDotContinueDefinitionFiles` 相当。
 * CLI でも `~/.continue/models` や `<workspace>/.continue/models` などの
 * ブロックディレクトリを injectBlocks として扱えるようにするための列挙を行う。
 * workspace 側を先、global 側を後に並べるのは core と同じ順序である。
 */
export function getLocalBlockDirs(
  blockType: string,
  options: LocalBlockOptions = {},
): string[] {
  const cwd = options.cwd ?? process.cwd();
  const continueHome = options.continueHome ?? env.continueHome;
  return [
    path.join(cwd, ".continue", blockType),
    path.join(continueHome, blockType),
  ];
}

function isYamlBlockFile(name: string): boolean {
  return YAML_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));
}

function safeRealpath(filePath: string): string | undefined {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return undefined;
  }
}

/**
 * ブロックディレクトリ内の YAML/Markdown 以外のファイルを無視しつつ、
 * 読み込み済みの内容を添えた file 系 PackageIdentifier を返す。
 * 同一実パスのファイル(例: continueHome が `<cwd>/.continue` である場合)は
 * 先頭を残して除去する。
 */
function collectYamlBlockFiles(dir: string): string[] {
  const files: string[] = [];

  const visit = (currentDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath);
      } else if (entry.isFile() && isYamlBlockFile(entry.name)) {
        files.push(entryPath);
      }
    }
  };

  visit(dir);
  return files;
}

export function getLocalBlockPackageIdentifiers(
  options: LocalBlockOptions = {},
): PackageIdentifier[] {
  const identifiers: PackageIdentifier[] = [];
  const seen = new Set<string>();

  for (const blockType of BLOCK_TYPES) {
    for (const dir of getLocalBlockDirs(blockType, options)) {
      for (const filePath of collectYamlBlockFiles(dir)) {
        const resolvedPath = safeRealpath(filePath) ?? filePath;
        if (seen.has(resolvedPath)) {
          continue;
        }

        try {
          const content = fs.readFileSync(filePath, "utf-8");
          seen.add(resolvedPath);
          identifiers.push({ uriType: "file", fileUri: filePath, content });
        } catch (error) {
          logger.warn(
            `Failed to read block file ${filePath}: ${formatError(error)}`,
          );
        }
      }
    }
  }

  return identifiers;
}
