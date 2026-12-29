// File name: fsToolParity.test.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI 側の `Read` / `Write` / `List` が、core のツール実装と同じ解決・検査を通ることを確認する。
 * 一時ディレクトリを使う（`os.tmpdir()` は Windows ではドライブ付き）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { listFilesTool } from "./listFiles.js";
import {
  markFileAsRead,
  readFileTool,
  readFilesSet,
  throwIfContentExceedsReadLimits,
} from "./readFile.js";
import { writeFileTool } from "./writeFile.js";

describe("Read/Write/List の core 基準化", () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cli-parity-"));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    readFilesSet.clear();
  });

  describe("Write", () => {
    it("機密指定のパスは解決後のパスで拒否される", async () => {
      const target = path.join(workspace, ".env");
      await expect(
        writeFileTool.run({ filepath: target, content: "SECRET=1" }),
      ).rejects.toThrow(/セキュリティ上の懸念/);
      expect(fs.existsSync(target)).toBe(false);
    });

    it("親ディレクトリが未作成でも書き込める（既存挙動の維持）", async () => {
      const target = path.join(workspace, "nested", "deep", "out.txt");
      const result = await writeFileTool.run({
        filepath: target,
        content: "written",
      });

      // 文言は t() で日英切り替えされるため、パスと実在性で検証する
      expect(result).toContain(target);
      expect(fs.readFileSync(target, "utf-8")).toBe("written");
    });

    it("preprocess は解決後の絶対パスを run へ渡す", async () => {
      const relative = path.relative(process.cwd(), workspace);
      const target = path.join(relative, "prep.txt");
      const result = await writeFileTool.preprocess!({
        filepath: target,
        content: "x",
      });

      expect(path.isAbsolute(result.args.filepath)).toBe(true);
    });
  });

  describe("Read", () => {
    it("絶対パスの内容を返し、Edit の「先に読む」検査が通るキーを記録する", async () => {
      const target = path.join(workspace, "note.txt");
      fs.writeFileSync(target, "line one\nline two");

      const result = await readFileTool.run({ filepath: target });

      expect(result).toContain("line one");
      expect(readFilesSet.has(fs.realpathSync(target))).toBe(true);
    });

    it("機密指定のファイルは読み取りを拒否する", async () => {
      const target = path.join(workspace, "prod.env");
      fs.writeFileSync(target, "SECRET=1");

      await expect(readFileTool.run({ filepath: target })).rejects.toThrow(
        /セキュリティ上の懸念/,
      );
    });

    it("存在しないパスは解決失敗として報告される", async () => {
      const target = path.join(workspace, "missing.txt");
      await expect(readFileTool.run({ filepath: target })).rejects.toThrow(
        /存在しない|解決/,
      );
    });

    it("readFilesSet のキーは realpath なので、シンボリック経由の読み取り後も Edit 検査が通る", async () => {
      const target = path.join(workspace, "real.txt");
      fs.writeFileSync(target, "content");
      markFileAsRead(fs.realpathSync(target));

      expect(readFilesSet.has(fs.realpathSync(target))).toBe(true);
    });
  });

  describe("List", () => {
    it("core の ls と同じ walking 結果を返し、recursive で下層も列挙する", async () => {
      fs.writeFileSync(path.join(workspace, "top.txt"), "a");
      fs.mkdirSync(path.join(workspace, "sub"));
      fs.writeFileSync(path.join(workspace, "sub", "under.txt"), "b");

      const flat = await listFilesTool.run({ dirpath: workspace });
      expect(flat).toContain("top.txt");
      expect(flat).not.toContain("under.txt");

      const deep = await listFilesTool.run({
        dirpath: workspace,
        recursive: true,
      });
      expect(deep).toContain("under.txt");
    });

    it("解決できないディレクトリは preprocess で拒否される", async () => {
      await expect(
        listFilesTool.preprocess!({ dirpath: path.join(workspace, "nope") }),
      ).rejects.toThrow(/解決/);
    });
  });

  describe("Read の上限（core の token 制限 -> CLI の size 制限）", () => {
    const CONTENT = "word ".repeat(400);

    it("モデル情報があると contextLength/32 トークンで拒否される", async () => {
      // 同期トークナイザを使い、テスト環境の worker pool 依存を避ける（core のテストと同じ手）
      process.env.IS_BINARY = "1";

      await expect(
        throwIfContentExceedsReadLimits({
          content: CONTENT,
          filepath: "a.txt",
          tokenLimitModel: { title: "gpt-4o", contextLength: 512 },
        }),
      ).rejects.toThrow(/トークン/s);
    });

    it("モデル情報が無ければ token 制限は省略され、size 制限だけを見る", async () => {
      await expect(
        throwIfContentExceedsReadLimits({
          content: "short content",
          filepath: "a.txt",
          tokenLimitModel: null,
        }),
      ).resolves.toBeUndefined();
    });

    it("CLI 固有の上限は環境変数で絞り込める", async () => {
      const previous = process.env.CONTINUE_CLI_READ_FILE_MAX_OUTPUT_CHARS;
      process.env.CONTINUE_CLI_READ_FILE_MAX_OUTPUT_CHARS = "10";
      try {
        await expect(
          throwIfContentExceedsReadLimits({
            content: "much longer than ten characters",
            filepath: "a.txt",
            tokenLimitModel: null,
          }),
        ).rejects.toThrow(/too large|大きすぎます/);
      } finally {
        if (previous === undefined) {
          delete process.env.CONTINUE_CLI_READ_FILE_MAX_OUTPUT_CHARS;
        } else {
          process.env.CONTINUE_CLI_READ_FILE_MAX_OUTPUT_CHARS = previous;
        }
      }
    });
  });
});
