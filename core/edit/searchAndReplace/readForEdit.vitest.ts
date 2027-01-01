import { describe, expect, it, vi } from "vitest";
import type { IDE } from "../..";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import {
  IDE_READ_LIMIT_BYTES,
  isPartialRead,
  readFileForEdit,
} from "./readForEdit";

const URI = "file:///C:/repo/big.java";
const cut = (text: string) => text.slice(0, IDE_READ_LIMIT_BYTES);
const big = "a".repeat(229_380);

function fakeIde(opts: {
  /** What each read returns, in order; the last repeats */
  reads: string[];
  size?: number;
  statsThrow?: boolean;
  noStats?: boolean;
}) {
  let n = 0;
  const readFile = vi.fn(
    async () => opts.reads[Math.min(n++, opts.reads.length - 1)],
  );
  const openFile = vi.fn(async () => {});
  const getFileStats = opts.noStats
    ? undefined
    : vi.fn(async () => {
        if (opts.statsThrow) throw new Error("stat failed");
        return { [URI]: { lastModified: 0, size: opts.size ?? 0 } };
      });
  return {
    ide: { readFile, openFile, getFileStats } as unknown as IDE,
    readFile,
    openFile,
  };
}

describe("isPartialRead", () => {
  it("is false for a complete read", () => {
    expect(isPartialRead("hello", 5)).toBe(false);
  });

  it("is true for a read cut at the limit of a larger file", () => {
    expect(isPartialRead(cut(big), big.length)).toBe(true);
  });

  it("is true for an empty read of a file that has bytes", () => {
    expect(isPartialRead("", 2_000_000)).toBe(true);
  });

  it("is false for an empty read of an empty file", () => {
    expect(isPartialRead("", 0)).toBe(false);
  });

  it("is false for a shorter open document that was edited (not a cut)", () => {
    expect(isPartialRead("a".repeat(50_000), 229_380)).toBe(false);
  });

  it("allows for a cut inside a multi-byte character (one U+FFFD)", () => {
    // 99,999 bytes then a replacement character, 3 bytes: 100,002
    const text = "a".repeat(99_999) + "\uFFFD";
    expect(isPartialRead(text, 229_380)).toBe(true);
  });

  it("counts bytes, not characters", () => {
    // 60,000 two-byte characters are 120,000 bytes: a whole 120,000 byte file
    expect(isPartialRead("é".repeat(60_000), 120_000)).toBe(false);
  });

  it("is false when the read is longer than the file's size on disk", () => {
    expect(isPartialRead("a".repeat(100_000), 90_000)).toBe(false);
  });
});

describe("readFileForEdit", () => {
  it("returns a small file after one read, without opening it", async () => {
    const { ide, openFile, readFile } = fakeIde({ reads: ["abc"], size: 3 });
    await expect(readFileForEdit(ide, URI)).resolves.toBe("abc");
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("opens the file without focus and reads it whole when the first read was cut", async () => {
    const { ide, openFile, readFile } = fakeIde({
      reads: [cut(big), big],
      size: big.length,
    });
    await expect(readFileForEdit(ide, URI)).resolves.toBe(big);
    expect(openFile).toHaveBeenCalledWith(URI, { preserveFocus: true });
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it("refuses, naming both sizes, when the read is still cut after opening", async () => {
    const { ide } = fakeIde({ reads: [cut(big)], size: big.length });
    const err = await readFileForEdit(ide, URI).catch((e) => e);
    expect(err).toBeInstanceOf(ContinueError);
    expect(err.reason).toBe(ContinueErrorReason.FileTooLarge);
    expect(err.message).toContain("100,000");
    expect(err.message).toContain("229,380");
    expect(err.message).toContain("Nothing was written");
  });

  it("refuses a file over 1 MB that reads as empty and still does after opening", async () => {
    const { ide } = fakeIde({ reads: [""], size: 2_000_000 });
    await expect(readFileForEdit(ide, URI)).rejects.toMatchObject({
      reason: ContinueErrorReason.FileTooLarge,
    });
  });

  it("trusts the read when the file's size cannot be had", async () => {
    const stats = fakeIde({ reads: [cut(big)], statsThrow: true });
    await expect(readFileForEdit(stats.ide, URI)).resolves.toBe(cut(big));
    expect(stats.openFile).not.toHaveBeenCalled();

    const none = fakeIde({ reads: ["abc"], noStats: true });
    await expect(readFileForEdit(none.ide, URI)).resolves.toBe("abc");
  });
});
