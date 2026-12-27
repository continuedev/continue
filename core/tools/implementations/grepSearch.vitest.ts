// File name: grepSearch.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { expect, test, vi } from "vitest";
import type { ToolExtras } from "../..";
import { ContinueErrorReason } from "../../util/errors";
import { GREP_SEARCH_TIMEOUT_MARKER } from "../../util/grepSearch";
import { grepSearchImpl } from "./grepSearch";

function makeExtras(
  dirExists: (uri: string) => Promise<boolean>,
  searchError?: string,
  searchOutput = "",
) {
  const getSearchResults = vi.fn(
    async (_query: string, _maxResults: number, _dirUri?: string) => {
      if (searchError) {
        throw new Error(searchError);
      }
      return searchOutput;
    },
  );
  const extras = {
    ide: {
      getWorkspaceDirs: async () => ["file:///w"],
      fileExists: dirExists,
      getSearchResults,
    },
  } as unknown as ToolExtras;
  return { extras, getSearchResults };
}

test("grepSearchImpl passes the resolved dirPath through to the IDE", async () => {
  const { extras, getSearchResults } = makeExtras(async (uri) =>
    uri.endsWith("/sub"),
  );

  await grepSearchImpl({ query: "foo", dirPath: "sub" }, extras);

  const [, maxResults, dirUri] = getSearchResults.mock.calls[0];
  expect(dirUri).toEqual(expect.stringContaining("/sub"));
  expect(maxResults).toBeGreaterThan(0);
});

test("grepSearchImpl leaves dirUri undefined when dirPath is omitted", async () => {
  const { extras, getSearchResults } = makeExtras(async () => true);

  await grepSearchImpl({ query: "foo" }, extras);

  const call = getSearchResults.mock.calls[0];
  expect(call[call.length - 1]).toBeUndefined();
});

test("grepSearchImpl fails for an unresolvable dirPath", async () => {
  const { extras, getSearchResults } = makeExtras(async () => false);

  await expect(
    grepSearchImpl({ query: "foo", dirPath: "missing" }, extras),
  ).rejects.toMatchObject({ reason: ContinueErrorReason.DirectoryNotFound });
  expect(getSearchResults).not.toHaveBeenCalled();
});

test("grepSearchImpl fails for an absolute dirPath that does not exist", async () => {
  const { extras, getSearchResults } = makeExtras(async () => false);

  await expect(
    grepSearchImpl({ query: "foo", dirPath: "~/missing" }, extras),
  ).rejects.toMatchObject({ reason: ContinueErrorReason.DirectoryNotFound });
  expect(getSearchResults).not.toHaveBeenCalled();
});

test("ripgrep regex parse errors are reported as an invalid pattern", async () => {
  const { extras } = makeExtras(
    async () => true,
    "regex parse error:\n    (unclosed\nerror: unclosed group",
  );

  const results = await grepSearchImpl({ query: "(unclosed" }, extras);
  expect(results[0].content).toContain("無効な正規表現パターン");
});

test("other ripgrep failures are not misreported as an invalid pattern", async () => {
  const { extras } = makeExtras(
    async () => true,
    "rg: C:\\Users\\me: Permission denied (os error 5)",
  );

  await expect(grepSearchImpl({ query: "foo" }, extras)).rejects.toMatchObject({
    reason: ContinueErrorReason.SearchExecutionFailed,
    message: expect.stringContaining("Permission denied"),
  });
});

test("query sanitization warnings reach the caller", async () => {
  const { extras } = makeExtras(async () => true);

  const results = await grepSearchImpl({ query: "foo\tbar" }, extras);
  expect(results.some((item) => item.name === "クエリ警告")).toBe(true);
});

test("grepSearchImpl returns ripgrep -l file paths in formatted output", async () => {
  const { extras } = makeExtras(async () => true, undefined, "./a.ts\n./b.ts");

  const results = await grepSearchImpl({ query: "foo" }, extras);

  expect(results[0].content).toBe("./a.ts\n./b.ts");
});

test("grepSearchImpl splits ripgrep -l file paths when requested", async () => {
  const { extras } = makeExtras(async () => true, undefined, "./a.ts\n./b.ts");

  const results = await grepSearchImpl(
    { query: "foo", splitByFile: true },
    extras,
  );

  expect(results).toHaveLength(2);
  expect(results.map((item) => item.uri?.value)).toEqual(["a.ts", "b.ts"]);
  expect(results.map((item) => item.content)).toEqual(["a.ts", "b.ts"]);
});

test("grepSearchImpl warns when a timed out search has no partial results", async () => {
  const { extras } = makeExtras(
    async () => true,
    undefined,
    GREP_SEARCH_TIMEOUT_MARKER,
  );

  const results = await grepSearchImpl({ query: "foo" }, extras);

  expect(results[0].content).toContain("検索は5秒で打ち切られました。");
  expect(results.some((item) => item.name === "検索タイムアウト警告")).toBe(
    true,
  );
});

test("grepSearchImpl keeps partial results when a search times out", async () => {
  const { extras } = makeExtras(
    async () => true,
    undefined,
    `./a.ts\n./b.ts\n${GREP_SEARCH_TIMEOUT_MARKER}`,
  );

  const results = await grepSearchImpl({ query: "foo" }, extras);

  expect(results[0].content).toBe("./a.ts\n./b.ts");
  expect(results.some((item) => item.name === "検索タイムアウト警告")).toBe(
    true,
  );
});
