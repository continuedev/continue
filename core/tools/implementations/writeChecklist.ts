// File name: writeChecklist.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolImpl } from ".";
import type { WriteChecklistArgs } from "../definitions/writeChecklist";

/** 「完了」とみなす status 値(大文字小文字は区別しない)。 */
const CHECKLIST_DONE_STATUSES = new Set(["done", "complete", "completed"]);

interface ChecklistJsonItem {
  content: string;
  status?: unknown;
}

function isChecklistJsonItem(value: unknown): value is ChecklistJsonItem {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ChecklistJsonItem).content === "string"
  );
}

/**
 * JSON 配列の要素群を Markdown チェックボックス行へ変換する。
 * 1 つでも形式に合わない要素があれば null を返し、透過判断に使う。
 */
function itemsToMarkdown(items: unknown[]): string | null {
  const lines: string[] = [];
  for (const item of items) {
    if (!isChecklistJsonItem(item)) {
      return null;
    }
    const checked =
      typeof item.status === "string" &&
      CHECKLIST_DONE_STATUSES.has(item.status.toLowerCase());
    lines.push(`- [${checked ? "x" : " "}] ${item.content}`);
  }
  return lines.join("\n");
}

/**
 * checklist 引数を Markdown チェックボックスリストの文字列へ正規化する。
 * モデルが `[{"content": "...", "status": "done"}]` のような JSON 配列文字列を
 * 誤って渡すことがあるため、その形式のみ変換し、それ以外はそのまま返す。
 * (GUI の ChecklistDisplay.tsx にも同じロジックのミラー実装がある点に注意)
 */
export function normalizeChecklist(checklist: string): string {
  const trimmed = checklist.trim();
  if (!trimmed.startsWith("[")) {
    return checklist;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return checklist;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return checklist;
  }
  return itemsToMarkdown(parsed) ?? checklist;
}

export const writeChecklistImpl: ToolImpl = (args: WriteChecklistArgs) => {
  const checklist = normalizeChecklist(args?.checklist ?? "");
  return Promise.resolve([
    {
      name: "Checklist",
      description: "タスクリスト",
      content: checklist,
    },
  ]);
};
