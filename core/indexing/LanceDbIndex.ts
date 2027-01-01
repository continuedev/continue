// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { RunResult } from "sqlite3";
import { v4 as uuidv4 } from "uuid";

import { isSupportedLanceDbCpuTargetForLinux } from "../config/util";
import type {
  BranchAndDir,
  Chunk,
  ILLM,
  IndexTag,
  IndexingProgressUpdate,
} from "../index";
import { getErrorMessage } from "../util/errors";
import { getLanceDbPath, migrate } from "../util/paths";
import { getUriPathBasename } from "../util/uri";

import { basicChunker } from "./chunk/basic.js";
import { chunkDocument, shouldChunk } from "./chunk/chunk.js";
import type { DatabaseConnection } from "./refreshIndex.js";
import { SqliteDb } from "./refreshIndex.js";
import type {
  CodebaseIndex,
  MarkCompleteCallback,
  PathAndCacheKey,
  RefreshIndexResults,
} from "./types";
import { IndexResultType } from "./types";

import type * as LanceType from "vectordb";
import { tagToString } from "./utils";

interface LanceDbRow {
  uuid: string;
  path: string;
  cachekey: string;
  vector: number[];
  [key: string]: unknown;
}

interface ItemWithChunks {
  item: PathAndCacheKey;
  chunks: Chunk[];
}

type ChunkMap = Map<string, ItemWithChunks>;

export class LanceDbIndex implements CodebaseIndex {
  private static lance: typeof LanceType | null = null;

  relativeExpectedTime = 13;
  get artifactId(): string {
    return `vectordb::${this.embeddingsProvider?.embeddingId}`;
  }

  /**
   * Factory method for creating LanceDbIndex instances.
   *
   * We dynamically import LanceDB only when supported to avoid native module loading errors
   * on incompatible platforms. LanceDB has CPU-specific native dependencies that can crash
   * the application if loaded on unsupported architectures.
   *
   * See isSupportedLanceDbCpuTargetForLinux() for platform compatibility details.
   */
  static async create(
    embeddingsProvider: ILLM,
    readFile: (filepath: string) => Promise<string>,
  ): Promise<LanceDbIndex | null> {
    if (!isSupportedLanceDbCpuTargetForLinux()) {
      return null;
    }

    try {
      this.lance = await import("vectordb");
      return new LanceDbIndex(embeddingsProvider, readFile);
    } catch (err) {
      console.error("Failed to load LanceDB:", err);
      return null;
    }
  }

  private constructor(
    private readonly embeddingsProvider: ILLM,
    private readonly readFile: (filepath: string) => Promise<string>,
  ) {
    if (!LanceDbIndex.lance) {
      throw new Error("LanceDB が初期化されていません");
    }
  }

  tableNameForTag(tag: IndexTag) {
    return tagToString(tag).replace(/[^\w-_.]/g, "");
  }

  private async createSqliteCacheTable(db: DatabaseConnection) {
    await db.exec(`CREATE TABLE IF NOT EXISTS lance_db_cache (
        uuid TEXT PRIMARY KEY,
        cacheKey TEXT NOT NULL,
        path TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        vector TEXT NOT NULL,
        startLine INTEGER NOT NULL,
        endLine INTEGER NOT NULL,
        contents TEXT NOT NULL
    )`);

    await new Promise((resolve) => {
      void migrate(
        "lancedb_sqlite_artifact_id_column",
        async () => {
          try {
            const pragma = await db.all("PRAGMA table_info(lance_db_cache)");

            // `pragma`（PRAGMA の結果行）を shadow しないよう、column と呼ぶ。
            const hasArtifactIdCol = pragma.some(
              (column) => column.name === "artifact_id",
            );

            if (!hasArtifactIdCol) {
              await db.exec(
                "ALTER TABLE lance_db_cache ADD COLUMN artifact_id TEXT NOT NULL DEFAULT 'UNDEFINED'",
              );
            }
          } finally {
            resolve(undefined);
          }
        },
        () => {
          resolve(undefined);
        },
      );
    });
  }

  private async computeRows(items: PathAndCacheKey[]): Promise<LanceDbRow[]> {
    const chunkMap = await this.collectChunks(items);
    const allChunks = Array.from(chunkMap.values()).flatMap(
      ({ chunks }) => chunks,
    );
    const embeddings = await this.getEmbeddings(allChunks);

    for (let i = embeddings.length - 1; i >= 0; i--) {
      if (embeddings[i] === undefined) {
        const chunk = allChunks[i];
        const chunks = chunkMap.get(chunk.filepath)?.chunks;
        if (chunks) {
          const index = chunks.findIndex((c) => c === chunk);
          if (index !== -1) {
            chunks.splice(index, 1);
          }
        }

        embeddings.splice(i, 1);
      }
    }

    return this.createLanceDbRows(chunkMap, embeddings);
  }

  private async collectChunks(items: PathAndCacheKey[]): Promise<ChunkMap> {
    const chunkMap: ChunkMap = new Map();

    for (const item of items) {
      try {
        const content = await this.readFile(item.path);

        if (!shouldChunk(item.path, content)) {
          continue;
        }

        const chunks = await this.getChunks(item, content);
        chunkMap.set(item.path, { item, chunks });
      } catch (err) {
        console.log(
          `LanceDBIndex, skipping ${item.path}: ${getErrorMessage(err)}`,
        );
      }
    }

    return chunkMap;
  }

  private async getChunks(
    item: PathAndCacheKey,
    content: string,
  ): Promise<Chunk[]> {
    if (!this.embeddingsProvider) {
      return [];
    }
    const chunks: Chunk[] = [];

    const chunkParams = {
      filepath: item.path,
      contents: content,
      maxChunkSize: this.embeddingsProvider.maxEmbeddingChunkSize,
      digest: item.cacheKey,
    };

    for await (const chunk of chunkDocument(chunkParams)) {
      if (chunk.content.length === 0) {
        throw new Error("適切にチャンク分割できませんでした");
      }

      chunks.push(chunk);
    }

    return chunks;
  }

  private async getEmbeddings(chunks: Chunk[]): Promise<number[][]> {
    if (!this.embeddingsProvider) {
      return [];
    }
    try {
      return await this.embeddingsProvider.embed(
        chunks.map((c) => c.content),
        "chunk",
      );
    } catch (err) {
      throw new Error(
        `プロバイダー ${this.embeddingsProvider.embeddingId} を使用して ${chunks.length} 個のチャンクの埋め込みを生成できませんでした: ${getErrorMessage(err)}`,
        { cause: err },
      );
    }
  }

  private createLanceDbRows(
    chunkMap: ChunkMap,
    embeddings: number[][],
  ): LanceDbRow[] {
    const results: LanceDbRow[] = [];
    let embeddingIndex = 0;

    for (const [path, { item, chunks }] of chunkMap) {
      for (const chunk of chunks) {
        results.push({
          path,
          cachekey: item.cacheKey,
          uuid: uuidv4(),
          vector: embeddings[embeddingIndex],
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          contents: chunk.content,
        });
        embeddingIndex++;
      }
    }

    return results;
  }

  /**
   * Due to a bug in indexing, some indexes have vectors
   * without the surrounding []. These would fail to parse
   * but this allows such existing indexes to function properly
   */
  private parseVector(vector: string): number[] {
    try {
      return JSON.parse(vector);
    } catch (_err) {
      try {
        return JSON.parse(`[${vector}]`);
      } catch (err2) {
        throw new Error(`ベクトルの解析に失敗しました: ${vector}`, {
          cause: err2,
        });
      }
    }
  }

  async *update(
    tag: IndexTag,
    results: RefreshIndexResults,
    markComplete: MarkCompleteCallback,
    _repoName: string | undefined,
  ): AsyncGenerator<IndexingProgressUpdate> {
    const lance = LanceDbIndex.lance;
    if (!lance) {
      throw new Error("LanceDB が初期化されていません");
    }
    const sqliteDb = await SqliteDb.get();
    await this.createSqliteCacheTable(sqliteDb);

    const lanceTableName = this.tableNameForTag(tag);
    const lanceDb = await lance.connect(getLanceDbPath());
    const existingLanceTables = await lanceDb.tableNames();

    let lanceTable: LanceType.Table | undefined = undefined;
    let needToCreateLanceTable = !existingLanceTables.includes(lanceTableName);

    const addComputedLanceDbRows = async (
      pathAndCacheKeys: PathAndCacheKey[],
      computedRows: LanceDbRow[],
    ) => {
      if (lanceTable) {
        if (computedRows.length > 0) {
          await lanceTable.add(computedRows);
        }
      } else if (existingLanceTables.includes(lanceTableName)) {
        lanceTable = await lanceDb.openTable(lanceTableName);
        needToCreateLanceTable = false;
        if (computedRows.length > 0) {
          await lanceTable.add(computedRows);
        }
      } else if (computedRows.length > 0) {
        lanceTable = await lanceDb.createTable(lanceTableName, computedRows);
        needToCreateLanceTable = false;
      }

      await markComplete(pathAndCacheKeys, IndexResultType.Compute);
    };

    yield {
      progress: 0,
      desc: `ベクトルを計算中: ${results.compute.length}件のファイル`,
      status: "indexing",
    };

    const dbRows = await this.computeRows(results.compute);
    await this.insertRows(sqliteDb, dbRows);
    await addComputedLanceDbRows(results.compute, dbRows);
    let accumulatedProgress = 0;

    for (const { path, cacheKey } of results.addTag) {
      const stmt = await sqliteDb.prepare(
        "SELECT * FROM lance_db_cache WHERE cacheKey = ? AND artifact_id = ?",
        cacheKey,
        this.artifactId,
      );
      const cachedItems = await stmt.all();

      const lanceRows: LanceDbRow[] = [];
      for (const item of cachedItems) {
        try {
          const vector = this.parseVector(item.vector);
          const { uuid, startLine, endLine, contents } = item;

          lanceRows.push({
            path,
            uuid,
            startLine,
            endLine,
            contents,
            cachekey: cacheKey,
            vector,
          });
        } catch (err) {
          console.warn(
            `LanceDBIndex, skipping ${item.path} due to invalid vector JSON:\n${item.vector}\n\nError: ${getErrorMessage(err)}`,
          );
        }
      }

      if (lanceRows.length > 0) {
        if (needToCreateLanceTable) {
          lanceTable = await lanceDb.createTable(lanceTableName, lanceRows);
          needToCreateLanceTable = false;
        } else if (lanceTable) {
          await lanceTable.add(lanceRows);
        } else {
          lanceTable = await lanceDb.openTable(lanceTableName);
          needToCreateLanceTable = false;
          await lanceTable.add(lanceRows);
        }
      }

      await markComplete([{ path, cacheKey }], IndexResultType.AddTag);
      accumulatedProgress += 1 / results.addTag.length / 3;
      yield {
        progress: accumulatedProgress,
        desc: `${getUriPathBasename(path)}の索引を作成中`,
        status: "indexing",
      };
    }

    if (!needToCreateLanceTable) {
      const toDel = [...results.removeTag, ...results.del];

      lanceTable ??= await lanceDb.openTable(lanceTableName);

      for (const { path, cacheKey } of toDel) {
        await lanceTable.delete(
          `cachekey = '${cacheKey}' AND path = '${path}'`,
        );

        accumulatedProgress += 1 / toDel.length / 3;
        yield {
          progress: accumulatedProgress,
          desc: `${getUriPathBasename(path)}を一時保存中`,
          status: "indexing",
        };
      }
    }

    await markComplete(results.removeTag, IndexResultType.RemoveTag);

    for (const { path, cacheKey } of results.del) {
      await sqliteDb.run(
        "DELETE FROM lance_db_cache WHERE cacheKey = ? AND path = ? AND artifact_id = ?",
        cacheKey,
        path,
        this.artifactId,
      );
      accumulatedProgress += 1 / results.del.length / 3;
      yield {
        progress: accumulatedProgress,
        desc: `${getUriPathBasename(path)}を削除中`,
        status: "indexing",
      };
    }

    await markComplete(results.del, IndexResultType.Delete);

    yield {
      progress: 1,
      desc: "ベクトルの計算が完了",
      status: "done",
    };
  }

  private async _retrieveForTag(
    tag: IndexTag,
    n: number,
    directory: string | undefined,
    vector: number[],
    db: any,
  ): Promise<LanceDbRow[]> {
    const tableName = this.tableNameForTag(tag);
    const tableNames = await db.tableNames();
    if (!tableNames.includes(tableName)) {
      console.warn("Table not found in LanceDB", tableName);
      return [];
    }

    const table = await db.openTable(tableName);
    let query = table.search(vector);
    if (directory) {
      query = query.where(`path LIKE '${directory}%'`).limit(300);
    } else {
      query = query.limit(n);
    }
    const results = await query.execute();
    return results.slice(0, n);
  }

  async retrieve(
    query: string,
    n: number,
    tags: BranchAndDir[],
    filterDirectory: string | undefined,
  ): Promise<Chunk[]> {
    const lance = LanceDbIndex.lance;
    if (!lance) {
      throw new Error("LanceDB が初期化されていません");
    }
    if (!this.embeddingsProvider) {
      return [];
    }

    // Use just the first chunk of the user query in case it is too long
    const chunks = [];
    for await (const chunk of basicChunker(
      query,
      this.embeddingsProvider.maxEmbeddingChunkSize,
    )) {
      chunks.push(chunk);
    }
    let vector: number[];
    try {
      [vector] = await this.embeddingsProvider.embed(
        chunks.map((c) => c.content),
        "query",
      );
    } catch (_err) {
      // If we fail to chunk, we just use what was happening before.
      [vector] = await this.embeddingsProvider.embed([query], "query");
    }

    const db = await lance.connect(getLanceDbPath());

    let allResults = [];
    for (const tag of tags) {
      const results = await this._retrieveForTag(
        { ...tag, artifactId: this.artifactId },
        n,
        filterDirectory,
        vector,
        db,
      );
      allResults.push(...results);
    }

    allResults = allResults
      .sort((a, b) => (a._distance as number) - (b._distance as number))
      .slice(0, n);

    const sqliteDb = await SqliteDb.get();
    const data = await sqliteDb.all(
      `SELECT * FROM lance_db_cache WHERE uuid in (${allResults
        .map((r) => `'${r.uuid}'`)
        .join(",")})`,
    );

    return data.map((d) => {
      return {
        digest: d.cacheKey,
        filepath: d.path,
        startLine: d.startLine,
        endLine: d.endLine,
        index: 0,
        content: d.contents,
      };
    });
  }

  private async insertRows(
    db: DatabaseConnection,
    rows: LanceDbRow[],
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      db.db.serialize(() => {
        db.db.exec("BEGIN", (err: Error | null) => {
          if (err) {
            reject(
              new Error("トランザクションの作成に失敗しました", { cause: err }),
            );
          }
        });

        const sql =
          "INSERT INTO lance_db_cache (uuid, cacheKey, path, artifact_id, vector, startLine, endLine, contents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
        rows.map((r) => {
          db.db.run(
            sql,
            [
              r.uuid,
              r.cachekey,
              r.path,
              this.artifactId,
              JSON.stringify(r.vector),
              r.startLine,
              r.endLine,
              r.contents,
            ],
            (result: RunResult, err: Error) => {
              if (err) {
                reject(
                  new Error("error inserting into lance_db_cache table", {
                    cause: err,
                  }),
                );
              }
            },
          );
        });
        db.db.exec("COMMIT", (err: Error | null) => {
          if (err) {
            reject(
              new Error(
                "error while committing insert into lance_db_rows transaction",
                { cause: err },
              ),
            );
          } else {
            resolve();
          }
        });
      });
    });
  }
}
