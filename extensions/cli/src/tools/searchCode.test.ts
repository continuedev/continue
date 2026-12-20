import { beforeEach, describe, expect, it, vi } from "vitest";

import { searchCodeTool } from "./searchCode.js";

const execFileAsync = vi.hoisted(() => vi.fn());

vi.mock("child_process", async () => {
  const { promisify } = await import("util");
  return {
    execFile: Object.assign(vi.fn(), { [promisify.custom]: execFileAsync }),
  };
});
vi.mock("find-up", () => ({ findUp: async () => undefined }));

describe("searchCodeTool", () => {
  beforeEach(() => {
    execFileAsync.mockReset().mockResolvedValue({ stdout: "", stderr: "" });
  });

  it.each([50, 150])("limits output for %i matches", async (count) => {
    const lines = Array.from({ length: count }, (_, i) => `file.ts:${i}:foo`);
    execFileAsync.mockResolvedValue({ stdout: lines.join("\n"), stderr: "" });

    const result = await searchCodeTool.run({ pattern: "foo", path: "." });

    expect(result).toContain(lines.slice(0, 100).join("\n"));
    if (count > 100) {
      expect(result).not.toContain(lines[100]);
      expect(result).toContain(
        "[Results truncated: showing 100 of 150 matches]",
      );
    } else {
      expect(result).not.toContain("[Results truncated:");
    }
  });

  it("filters out lines longer than 1000 characters", async () => {
    const long = "a".repeat(1001);
    execFileAsync.mockResolvedValue({
      stdout: `path/file.ts:1:${long}\npath/file.ts:2:match`,
      stderr: "",
    });

    const result = await searchCodeTool.run({ pattern: "match", path: "." });

    expect(result).toContain("path/file.ts:2:match");
    expect(result).not.toContain(long);
    expect(result).not.toContain("[Results truncated:");
  });

  it("passes the glob, quoted pattern and path as separate arguments", async () => {
    const pattern = '-console.log("hello world")';
    await searchCodeTool.run({ pattern, path: ".", file_pattern: "*.ts" });

    expect(execFileAsync).toHaveBeenLastCalledWith("rg", [
      "--line-number",
      "--with-filename",
      "--color",
      "never",
      "-g",
      "*.ts",
      "-e",
      pattern,
      "--",
      ".",
    ]);
  });

  it("passes a multiword pattern as one argument without ripgrep", async () => {
    execFileAsync.mockRejectedValueOnce(new Error("rg not installed"));
    const pattern = "-hello world";
    await searchCodeTool.run({ pattern, path: "." });

    if (process.platform === "win32") {
      expect(execFileAsync).toHaveBeenLastCalledWith(
        "findstr",
        ["/S", "/N", "/P", "/R", `/C:${pattern}`, "*"],
        { cwd: "." },
      );
    } else {
      expect(execFileAsync).toHaveBeenLastCalledWith(
        "grep",
        ["-R", "-n", "-H", "-I", "-e", pattern, "--", "."],
        { cwd: "." },
      );
    }
  });
});
