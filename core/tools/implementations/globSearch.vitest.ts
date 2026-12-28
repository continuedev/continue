// File name: globSearch.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { expect, test, vi } from "vitest";
import type { ToolExtras } from "../..";
import { ContinueErrorReason } from "../../util/errors";
import { fileGlobSearchImpl } from "./globSearch";

function makeExtras(
  dirExists: (uri: string) => Promise<boolean>,
  results: string[] = ["file:///w/sub/a.ts"],
) {
  const getFileResults = vi.fn(
    async (_pattern: string, _maxResults: number, _dirUri?: string) => results,
  );
  const extras = {
    ide: {
      getWorkspaceDirs: async () => ["file:///w"],
      fileExists: dirExists,
      getFileResults,
    },
  } as unknown as ToolExtras;
  return { extras, getFileResults };
}

test("fileGlobSearchImpl passes the resolved dirPath through to the IDE", async () => {
  const { extras, getFileResults } = makeExtras(async (uri) =>
    uri.endsWith("/sub"),
  );

  await fileGlobSearchImpl({ pattern: "*.ts", dirPath: "sub" }, extras);

  const [, maxResults, dirUri] = getFileResults.mock.calls[0];
  expect(maxResults).toBeGreaterThan(0);
  expect(dirUri).toEqual(expect.stringContaining("/sub"));
});

test("fileGlobSearchImpl leaves dirUri undefined when dirPath is omitted", async () => {
  const { extras, getFileResults } = makeExtras(async () => true);

  await fileGlobSearchImpl({ pattern: "*.ts" }, extras);

  const call = getFileResults.mock.calls[0];
  expect(call[call.length - 1]).toBeUndefined();
});

test("fileGlobSearchImpl fails for an unresolvable dirPath", async () => {
  const { extras, getFileResults } = makeExtras(async () => false);

  await expect(
    fileGlobSearchImpl({ pattern: "*.ts", dirPath: "missing" }, extras),
  ).rejects.toMatchObject({ reason: ContinueErrorReason.DirectoryNotFound });
  expect(getFileResults).not.toHaveBeenCalled();
});

test("fileGlobSearchImpl explains the search scope when nothing is found", async () => {
  const { extras } = makeExtras(async () => true, []);

  const results = await fileGlobSearchImpl({ pattern: "*.md" }, extras);

  expect(results).toHaveLength(1);
  expect(results[0].content).toContain("ファイルが見つかりませんでした");
  // 検索範囲外（.gitignore・隠し・機密）と dirPath 回避を案内する。
  expect(results[0].content).toContain("dirPath");
});
