// File name: ChecklistDisplay.tsx
// © 2026 Schwarzemona All rights reserved.
import { CheckIcon } from "@heroicons/react/24/outline";

interface ChecklistLine {
  text: string;
  checked: boolean;
}

const CHECKLIST_LINE_PATTERN = /^\s*-\s*\[([ xX])\]\s+(.*)$/;

/**
 * Markdown のチェックボックスリスト行を解析する。
 * パターンに合わない行はそのままテキスト行として扱う(チェックなし扱い)。
 */
export function parseChecklistLines(checklist: string): ChecklistLine[] {
  return checklist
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
