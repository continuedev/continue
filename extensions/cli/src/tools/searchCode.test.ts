// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: searchCode.test.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI `Search` が core の `grep_search` 定義・実装へ寄っていることを確認する。
 */
import { spawnSync } from "node:child_process";

import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { describe, expect, it } from "vitest";

import { searchCodeTool } from "./searchCode.js";

const hasRipgrep = spawnSync("rg", ["--version"]).status === 0;

describe("searchCodeTool", () => {
  it("uses the core grep_search parameter schema", () => {
    expect(searchCodeTool.parameters).toMatchObject({
      type: "object",
      required: ["query"],
      properties: {
        query: expect.any(Object),
        dirpath: expect.any(Object),
      },
    });
  });

  it.runIf(hasRipgrep)(
    "returns matching file paths from the workspace",
    async () => {
      const result = await searchCodeTool.run({
        query: "searchCodeTool",
        dirpath: "src/tools",
      });

      expect(result).toContain("検索結果");
      expect(result).toContain("searchCode.ts");
    },
  );

  it.runIf(!hasRipgrep)("surfaces the ripgrep requirement", async () => {
    await expect(
      searchCodeTool.run({
        query: "searchCodeTool",
        dirpath: "src/tools",
      }),
    ).rejects.toThrow(/ripgrep/);
  });

  it("fails with a core directory-not-found reason for an unknown dirpath", async () => {
    const error = await searchCodeTool
      .run({
        query: "needle",
        dirpath: "src/definitely-not-a-real-search-dir",
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.DirectoryNotFound);
  });
});
