// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * `Search` の出力整形と検索挙動。
 * 実行系は `src/coreBridge/ripgrep.ts`（spawn 実行）を使うため、モックではなく
 * ripgrep の実在でテストを分ける（ADR 032 に従い、OS 名ではなく実行可能性で判定する）。
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const hasRipgrep = spawnSync("rg", ["--version"]).status === 0;

import {
  DEFAULT_SEARCH_MAX_RESULT_CHARS,
  formatSearchOutput,
  searchCodeTool,
} from "./searchCode.js";

function makeOutput(lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

describe("searchCodeTool output formatting", () => {
  it("keeps long lines in shortened form instead of dropping them", () => {
    const longLine = `a.ts:1:${"x".repeat(DEFAULT_SEARCH_MAX_RESULT_CHARS + 50)}`;
    const result = formatSearchOutput({
      pattern: "x",
      stdout: makeOutput([longLine, "b.ts:2:short"]),
      maxResults: 100,
      maxLineChars: DEFAULT_SEARCH_MAX_RESULT_CHARS,
    });

    expect(result).toContain("b.ts:2:short");
    expect(result).toContain("この行は全");
    expect(result).toContain("1行は1000文字で省略しました");
  });

  it("notes the result count when the cap is exceeded", () => {
    const result = formatSearchOutput({
      pattern: "foo",
      stdout: makeOutput(
        Array.from({ length: 120 }, (_, i) => `f${i}.ts:${i}:foo`),
      ),
      maxResults: 100,
      maxLineChars: DEFAULT_SEARCH_MAX_RESULT_CHARS,
    });

    const body = result.split("\n");
    expect(body.filter((line) => line.includes(":foo")).length).toBe(100);
    expect(result).toContain("120件のうち先頭100件を表示しました");
  });

  it("explains the search scope when nothing matched", () => {
    const result = formatSearchOutput({
      pattern: "nothing",
      stdout: "",
      maxResults: 100,
      maxLineChars: DEFAULT_SEARCH_MAX_RESULT_CHARS,
    });

    expect(result).toContain("一致する項目は見つかりませんでした");
    expect(result).toContain(".gitignoreで無視されるファイル");
  });

  it("mentions ripgrep query adjustments when the query was rewritten", () => {
    const result = formatSearchOutput({
      pattern: "a(",
      stdout: makeOutput(["a.ts:1:a("]),
      maxResults: 100,
      maxLineChars: DEFAULT_SEARCH_MAX_RESULT_CHARS,
      queryWarning: "正規表現として解釈できないため文字列検索に切り替えました",
    });

    expect(result).toContain("クエリをripgrep向けに調整しました");
  });
});

describe("searchCodeTool with ripgrep", () => {
  let workspace: string;

  const prepare = () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cli-search-"));
    fs.writeFileSync(
      path.join(workspace, "a.ts"),
      "first line\nmatch here\nthird line\n",
    );
    fs.mkdirSync(path.join(workspace, "sub"));
    fs.writeFileSync(path.join(workspace, "sub", "b.txt"), "ignored by glob\n");
    process.chdir(workspace);
  };

  const cleanup = () => {
    process.chdir(os.tmpdir());
    fs.rmSync(workspace, { recursive: true, force: true });
  };

  it.runIf(hasRipgrep)("returns matching lines as path:line:content", () => {
    prepare();
    try {
      return searchCodeTool
        .run({ pattern: "match", path: "." })
        .then((result) => {
          expect(result).toContain("a.ts:2:match here");
        });
    } finally {
      cleanup();
    }
  });

  it.runIf(hasRipgrep)("applies file_pattern as a glob filter", () => {
    prepare();
    try {
      return searchCodeTool
        .run({ pattern: "ignored", path: ".", file_pattern: "*.ts" })
        .then((result) => {
          expect(result).toContain("一致する項目は見つかりませんでした");
        });
    } finally {
      cleanup();
    }
  });

  it.runIf(hasRipgrep)("reports an invalid regex without throwing", () => {
    prepare();
    try {
      return searchCodeTool
        .run({ pattern: "(unclosed", path: "." })
        .then((result) => {
          expect(result).toContain("一致");
        });
    } finally {
      cleanup();
    }
  });

  it.runIf(!hasRipgrep)("is skipped when ripgrep is unavailable", () => {
    expect(hasRipgrep).toBe(false);
  });
});
