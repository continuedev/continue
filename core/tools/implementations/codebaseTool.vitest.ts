// File name: codebaseTool.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { beforeEach, expect, test, vi } from "vitest";
import type { ToolExtras } from "../..";

const { retrieveMock } = vi.hoisted(() => ({ retrieveMock: vi.fn() }));

vi.mock("../../context/retrieval/retrieval", () => ({
  retrieveContextItemsFromEmbeddings: retrieveMock,
}));

// vi.mock は import 文より前に hoist されるため、通常の import で良い
import { codebaseToolImpl } from "./codebaseTool";

function makeExtras(): ToolExtras {
  return {
    config: { selectedModelByRole: { embed: undefined, rerank: undefined } },
    ide: {},
    llm: {},
    fetch: vi.fn(),
  } as unknown as ToolExtras;
}

const INSTRUCTIONS_ITEM = {
  name: "Instructions",
  description: "Instructions",
  content: "以下の質問に関連があるファイルは上記です。",
  hidden: true,
};

beforeEach(() => {
  retrieveMock.mockReset();
});

test("codebaseToolImpl aggregates file results into a single uri-less item", async () => {
  retrieveMock.mockResolvedValue([
    INSTRUCTIONS_ITEM,
    {
      name: "util.ts (1-10)",
      description: "core/util.ts",
      content: "core/util.ts",
      uri: { type: "file", value: "file:///w/core/util.ts" },
    },
    {
      name: "index.ts",
      description: "core/index.ts",
      content: "core/index.ts",
      uri: { type: "file", value: "file:///w/core/index.ts" },
    },
  ]);

  const results = await codebaseToolImpl({ query: "foo" }, makeExtras());

  // uri が無いことで openContextItem の仮想ファイル経路 (showVirtualFile) を通る。
  // content は assistant へ渡る tool result (output[].content の \n 結合) と同一。
  expect(results).toHaveLength(1);
  expect(results[0].content).toBe("core/util.ts\ncore/index.ts");
  expect(results[0].uri).toBeUndefined();
});

test("codebaseToolImpl keeps the relevance order and collapses a repeated file to its first occurrence", async () => {
  retrieveMock.mockResolvedValue([
    INSTRUCTIONS_ITEM,
    {
      name: "zeta.ts (1-10)",
      description: "core/zeta.ts",
      content: "core/zeta.ts",
      uri: { type: "file", value: "file:///w/core/zeta.ts" },
    },
    {
      name: "alpha.ts (1-10)",
      description: "gui/alpha.ts",
      content: "gui/alpha.ts",
      uri: { type: "file", value: "file:///w/gui/alpha.ts" },
    },
    {
      // 同一ファイルの別チャンク（関連度は下位）
      name: "zeta.ts (40-77)",
      description: "core/zeta.ts",
      content: "core/zeta.ts",
      uri: { type: "file", value: "file:///w/core/zeta.ts" },
    },
    {
      // 別ディレクトリの同名ファイルは区別する
      name: "zeta.ts (1-10)",
      description: "packages/zeta.ts",
      content: "packages/zeta.ts",
      uri: { type: "file", value: "file:///w/packages/zeta.ts" },
    },
  ]);

  const results = await codebaseToolImpl({ query: "foo" }, makeExtras());

  // 関連度順を保持し、同一 uri は初出だけ残す。
  expect(results[0].content).toBe(
    "core/zeta.ts\ngui/alpha.ts\npackages/zeta.ts",
  );
});

test("codebaseToolImpl reports no results when retrieval finds no file", async () => {
  retrieveMock.mockResolvedValue([
    { ...INSTRUCTIONS_ITEM, content: "結果が見つかりませんでした" },
  ]);

  const results = await codebaseToolImpl({ query: "foo" }, makeExtras());

  expect(results).toHaveLength(1);
  expect(results[0].content).toContain(
    "クエリ「foo」に関連ファイルが見つかりませんでした",
  );
  expect(results[0].uri).toBeUndefined();
});

test("codebaseToolImpl reports retrieval failures without a file uri", async () => {
  retrieveMock.mockRejectedValue(new Error("index unavailable"));

  const results = await codebaseToolImpl({ query: "foo" }, makeExtras());

  expect(results).toHaveLength(1);
  expect(results[0].content).toContain("コードベースの検索に失敗しました");
  expect(results[0].uri).toBeUndefined();
});
