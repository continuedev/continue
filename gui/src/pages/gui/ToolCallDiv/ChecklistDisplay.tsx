// File name: ChecklistDisplay.tsx
// © 2026 Schwarzemona All rights reserved.
import { CheckIcon } from "@heroicons/react/24/outline";

interface ChecklistLine {
  text: string;
  checked: boolean;
}

const CHECKLIST_LINE_PATTERN = /^\s*-\s*\[([ xX])\]\s+(.*)$/;

// 以下は core/tools/implementations/writeChecklist.ts の normalizeChecklist の
// ミラー実装。GUI から core の実行時コードを import できないため重複している。
// 「完了」とみなす status 値(大文字小文字は区別しない)。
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
 */
function normalizeChecklist(checklist: string): string {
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

/**
 * Markdown のチェックボックスリスト行を解析する。
 * パターンに合わない行はそのままテキスト行として扱う(チェックなし扱い)。
 */
export function parseChecklistLines(checklist: string): ChecklistLine[] {
  return normalizeChecklist(checklist)
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const match = CHECKLIST_LINE_PATTERN.exec(line);
      if (match) {
        return { text: match[2], checked: match[1].toLowerCase() === "x" };
      }
      return { text: line, checked: false };
    });
}

interface ChecklistDisplayProps {
  checklist: string;
}

/**
 * write_checklist ツール呼び出しの表示用コンポーネント。
 * 表示専用で編集はできない(編集は次のツール呼び出しで行われる)。
 */
export function ChecklistDisplay({ checklist }: ChecklistDisplayProps) {
  const lines = parseChecklistLines(checklist);
  if (lines.length === 0) {
    return null;
  }
  return (
    <div
      // 見出し(ツール呼び出しのステータス文言)より一段字下げて、
      // チェックリスト本体が下位要素であることを視覚的に示す。
      className="flex flex-col gap-0.5 pr-1 pl-4 text-sm"
      data-testid="checklist-display"
    >
      {lines.map((line, index) => {
        const lineKey = `checklist-${index}-${line.text}`;
        return (
          <div
            key={lineKey}
            className="flex flex-row items-start gap-1.5"
            data-testid={`checklist-line-${index}`}
          >
            {line.checked ? (
              <CheckIcon className="text-success mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <span
                className="border-description mt-1 h-2.5 w-2.5 shrink-0 rounded-xs border border-solid"
                data-testid="checklist-unchecked-box"
              />
            )}
            <span
              className={`wrap-break-word ${
                line.checked
                  ? "text-description line-through"
                  : "text-foreground"
              }`}
            >
              {line.text}
            </span>
          </div>
        );
      })}
    </div>
  );
}
