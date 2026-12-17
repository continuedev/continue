import { beforeEach, describe, expect, it, vi } from "vitest";

import { countTokensAsync } from "../../llm/countTokens";
import { basicChunker } from "./basic.js";

vi.mock("../../llm/countTokens", () => ({
  countTokensAsync: vi.fn(),
}));

const mockCountTokens = vi.mocked(countTokensAsync);

async function collectChunks(contents: string, maxChunkSize: number) {
  const chunks: { content: string; startLine: number; endLine: number }[] = [];
  for await (const chunk of basicChunker(contents, maxChunkSize)) {
    chunks.push(chunk);
  }
  return chunks;
}

describe("basicChunker", () => {
  beforeEach(() => {
    mockCountTokens.mockReset();
  });

  it("should yield no chunks for empty content", async () => {
    expect(await collectChunks("", 10)).toEqual([]);
  });

  it("should yield a single chunk if the whole content fits", async () => {
    mockCountTokens.mockResolvedValue(1);

    expect(await collectChunks("line1\nline2\nline3", 10)).toEqual([
      { content: "line1\nline2\nline3\n", startLine: 0, endLine: 2 },
    ]);
  });

  it("should yield no chunks for a minified single-line file that is oversized", async () => {
    mockCountTokens.mockResolvedValue(50);

    expect(await collectChunks("const a=1;".repeat(100), 10)).toEqual([]);
  });

  it("should skip an oversized first line without emitting empty chunks", async () => {
    mockCountTokens.mockImplementation(async (line) =>
      line === "oversized" ? 20 : 2,
    );

    expect(await collectChunks("oversized\nline2\nline3", 10)).toEqual([
      { content: "line2\nline3\n", startLine: 1, endLine: 2 },
    ]);
  });

  it("should report correct line numbers after skipping an oversized middle line", async () => {
    mockCountTokens.mockImplementation(async (line) =>
      line === "oversized" ? 20 : 2,
    );

    expect(
      await collectChunks("line1\nline2\noversized\nline4\nline5", 10),
    ).toEqual([
      { content: "line1\nline2\n", startLine: 0, endLine: 1 },
      { content: "line4\nline5\n", startLine: 3, endLine: 4 },
    ]);
  });

  it("should not emit an empty chunk when the last line is oversized", async () => {
    mockCountTokens.mockImplementation(async (line) =>
      line === "oversized" ? 20 : 2,
    );

    expect(await collectChunks("line1\nline2\noversized", 10)).toEqual([
      { content: "line1\nline2\n", startLine: 0, endLine: 1 },
    ]);
  });
});
