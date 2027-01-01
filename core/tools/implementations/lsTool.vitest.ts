// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { expect, test, vi } from "vitest";
import type { ToolExtras } from "../..";
import * as walkDirModule from "../../indexing/walkDir";
import { lsToolImpl, resolveLsToolDirPath } from "./lsTool";

vi.mock("../../indexing/walkDir");

const mockExtras = {
  ide: {
    fileExists: async (_path: string) => true,
    getWorkspaceDirs: async () => ["dir1"],
  },
} as unknown as ToolExtras;

test("resolveLsToolDirPath handles undefined path", () => {
  expect(resolveLsToolDirPath(undefined)).toBe(".");
});

test("resolveLsToolDirPath handles empty string", () => {
  expect(resolveLsToolDirPath("")).toBe(".");
});

test("resolveLsToolDirPath handles dot", () => {
  expect(resolveLsToolDirPath(".")).toBe(".");
});

test("resolveLsToolDirPath handles dot relative", () => {
  expect(resolveLsToolDirPath("./hi")).toBe("./hi");
});

test("resolveLsToolDirPath normalizes backslashes to forward slashes", () => {
  expect(resolveLsToolDirPath("path\\to\\dir")).toBe("path/to/dir");
});

test("resolveLsToolDirPath preserves forward slashes", () => {
  expect(resolveLsToolDirPath("path/to/dir")).toBe("path/to/dir");
});

test("resolveLsToolDirPath preserves hidden directory paths", () => {
  expect(resolveLsToolDirPath(".continue/rules")).toBe(".continue/rules");
});

test("resolveLsToolDirPath preserves hidden directory name only", () => {
  expect(resolveLsToolDirPath(".git")).toBe(".git");
});

test("resolveLsToolDirPath preserves parent directory references", () => {
  expect(resolveLsToolDirPath("..")).toBe("..");
  expect(resolveLsToolDirPath("../foo")).toBe("../foo");
});

test("lsToolImpl truncates output when entries exceed MAX_LS_TOOL_LINES", async () => {
  // Generate more than MAX_LS_TOOL_LINES entries (which is 200)
  const mockEntries = Array.from({ length: 250 }, (_, i) => `file${i}.txt`);

  // Mock walkDir to return our large array
  vi.spyOn(walkDirModule, "walkDir").mockResolvedValue(mockEntries);

  const result = await lsToolImpl(
    { dirpath: "testDir", recursive: true },
    mockExtras,
  );

  // Check that the result contains the truncation message
  expect(result.length).toBe(2);
  expect(result[0].content).toContain("file1.txt");
  expect(result[0].content).toContain("file199.txt");
  expect(result[1].content).toContain("非再帰的な検索を試してください");
  expect(result[1].content).toContain("50個のlsエントリが切り詰められました");

  // Check that only MAX_LS_TOOL_LINES entries are included
  const contentLines = result[0].content.split("\n");
  // Account for the truncation message line
  expect(contentLines.length).toBe(200);

  // Check the suggestion to use non-recursive search is included
  expect(result[1].content).toContain("非再帰的な検索を試してください");
});

test("lsToolImpl shows truncation message without suggestion for non-recursive search", async () => {
  // Generate more than MAX_LS_TOOL_LINES entries
  const mockEntries = Array.from({ length: 250 }, (_, i) => `file${i}.txt`);

  // Mock walkDir to return our large array
  vi.spyOn(walkDirModule, "walkDir").mockResolvedValue(mockEntries);

  const result = await lsToolImpl(
    { dirpath: "testDir", recursive: false },
    mockExtras,
  );

  // Check that the result contains the truncation message
  expect(result.length).toBe(2);
  expect(result[1].content).toContain("50個のlsエントリが切り詰められました");

  // Check that the suggestion to use non-recursive search is NOT included
  expect(result[1].content).not.toContain("非再帰的な検索を試してください");
});

test("lsToolImpl accepts legacy dirPath arg (transitional, ADR 118)", async () => {
  vi.spyOn(walkDirModule, "walkDir").mockResolvedValue([]);

  const result = await lsToolImpl({ dirPath: "legacyDir" }, mockExtras);

  expect(result.length).toBe(1);
  expect(result[0].content).toBe(
    "「legacyDir」にファイルやフォルダは見つかりませんでした",
  );
});

test("lsToolImpl shows message when no files are found", async () => {
  // Mock walkDir to return empty array
  vi.spyOn(walkDirModule, "walkDir").mockResolvedValue([]);

  const result = await lsToolImpl({ dirpath: "emptyDir" }, mockExtras);

  // Check that the result contains the "no files found" message
  expect(result.length).toBe(1);
  expect(result[0].content).toBe(
    "「emptyDir」にファイルやフォルダは見つかりませんでした",
  );
});
