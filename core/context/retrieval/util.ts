// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Chunk, ContextItem } from "../../index";
import { deduplicateArray } from "../../util/index";
import { getUriDescription } from "../../util/uri";

export function deduplicateChunks(chunks: Chunk[]): Chunk[] {
  return deduplicateArray(chunks, (a, b) => {
    return (
      a.filepath === b.filepath &&
      a.startLine === b.startLine &&
      a.endLine === b.endLine
    );
  });
}

/**
 * 検索 Chunk を ContextItem へ変換する。
 *
 * 並びは入力順（検索パイプラインが作った関連度順）をそのまま保持する。
 * ここでファイルパスや名前の整列順へ並べ替えると、assistant へ渡る一覧と
 * GUI のクリック表示から関連度が失われるため、この関数では sort しない。
 */
export function chunksToContextItems(
  chunks: Chunk[],
  workspaceDirs: string[],
): ContextItem[] {
  return chunks.map((chunk) => {
    const { relativePathOrBasename, last2Parts, baseName } = getUriDescription(
      chunk.filepath,
      workspaceDirs,
    );

    if (baseName === "package.json") {
      console.warn("Retrieval pipeline: package.json detected");
    }

    return {
      // startLine = -1 はツール検索由来のため行番号を表示しない
      name:
        chunk.startLine === -1
          ? baseName
          : `${baseName} (${chunk.startLine + 1}-${chunk.endLine + 1})`,
      description: last2Parts,
      content: `${relativePathOrBasename}`,
      uri: {
        type: "file" as const,
        value: chunk.filepath,
      },
    };
  });
}
