// File name: ChecklistDisplay.test.tsx
// © 2026 Schwarzemona All rights reserved.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChecklistDisplay, parseChecklistLines } from "./ChecklistDisplay";

describe("parseChecklistLines", () => {
  it("parses checked and unchecked items", () => {
    expect(parseChecklistLines("- [ ] 調査\n- [x] 実装\n- [X] テスト")).toEqual(
      [
        { text: "調査", checked: false },
        { text: "実装", checked: true },
        { text: "テスト", checked: true },
      ],
    );
  });

  it("keeps non-checkbox lines as unchecked text lines", () => {
    expect(parseChecklistLines("見出し\n- [ ] タスク")).toEqual([
      { text: "見出し", checked: false },
      { text: "タスク", checked: false },
    ]);
  });

  it("skips blank lines", () => {
    expect(parseChecklistLines("- [ ] a\n\n   \n- [x] b")).toHaveLength(2);
  });

  it("normalizes a JSON array checklist from the model to checkbox lines", () => {
    const json =
      '[{"content": "lint 指摘を修正する", "status": "done"}, {"content": "テストを書く", "status": "pending"}]';
    expect(parseChecklistLines(json)).toEqual([
      { text: "lint 指摘を修正する", checked: true },
      { text: "テストを書く", checked: false },
    ]);
  });

  it("passes malformed JSON-like text through as a plain line", () => {
    expect(parseChecklistLines("[{bad")).toEqual([
      { text: "[{bad", checked: false },
    ]);
  });
});

describe("ChecklistDisplay", () => {
  it("renders one line per checklist entry", () => {
    render(<ChecklistDisplay checklist={"- [ ] 調査\n- [x] 実装"} />);

    expect(screen.getByTestId("checklist-line-0").textContent).toContain(
      "調査",
    );
    expect(screen.getByTestId("checklist-line-1").textContent).toContain(
      "実装",
    );
    // 未完了行にのみ未チェックボックスが表示される
    expect(screen.getAllByTestId("checklist-unchecked-box")).toHaveLength(1);
  });

  it("renders nothing for an empty checklist", () => {
    const { container } = render(<ChecklistDisplay checklist="   " />);
    expect(container.innerHTML).toBe("");
  });
});
