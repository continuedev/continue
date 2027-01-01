// File name: argAliases.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI 公開パラメータのレガシー引数名エイリアス。
 *
 * 公開引数名は core 定義と同一命名を正とし、パス系の綴りは全小連結とする
 * （例: `Write.contents`、`Edit.filepath`、`List.dirpath`、`Skills.skillName`、ADR 118）。
 * 既存セッションの履歴やモデルの旧式出力との互換のため、旧名は
 * 「受理するが新規生成には使わない」レガシーエイリアスとして扱う
 * （`Bash`→`Terminal` の前例に従う。レガシー受理は移行期の暫定処置であり、
 * いずれ撤去する前提）。
 *
 * 正規化は `preprocessStreamedToolCalls` で必須引数検査の前に適用するため、
 * 各ツールの `preprocess` は原則として新名のみ受け取ればよい。
 */

/** toolName -> { 正式名: [レガシー名, ...] } */
export const LEGACY_ARG_ALIASES: Record<string, Record<string, string[]>> = {
  Write: { contents: ["content"] },
  Edit: { filepath: ["file_path"] },
  MultiEdit: { filepath: ["file_path"] },
  List: { dirpath: ["dirPath"] },
  Skills: { skillName: ["skill_name"] },
};

/**
 * 旧引数名が渡された場合、正式名へ値を移し、旧名を削除した新しい args を返す。
 * 正式名が既に存在する場合は旧名の値を無視して旧キーのみ除去する。
 * 入力は変更しない。
 */
export function normalizeLegacyToolArgs(
  toolName: string,
  args: Record<string, unknown> | undefined | null,
): Record<string, unknown> {
  if (!args || typeof args !== "object") {
    return {};
  }

  const aliases = LEGACY_ARG_ALIASES[toolName];
  if (!aliases) {
    return args;
  }

  const isPresent = (value: unknown) => value !== undefined && value !== null;

  let normalized: Record<string, unknown> = args;
  for (const [newName, legacyNames] of Object.entries(aliases)) {
    const legacyPresent = legacyNames.filter((name) => isPresent(args[name]));
    if (legacyPresent.length === 0) {
      continue;
    }
    if (normalized === args) {
      normalized = { ...args };
    }
    if (!isPresent(normalized[newName])) {
      normalized[newName] = args[legacyPresent[0]];
    }
    for (const legacyName of legacyPresent) {
      delete normalized[legacyName];
    }
  }

  return normalized;
}
