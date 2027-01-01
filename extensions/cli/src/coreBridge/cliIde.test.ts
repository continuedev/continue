// File name: cliIde.test.ts
// © 2026 Schwarzemona All rights reserved.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { CliIde } from "./cliIde.js";
import { trimIncompleteLastLine } from "./ripgrep.js";

// ADR 032 に従い、ripgrep の有無は OS 名でなく実行可能性で判定する
function canRunRipgrep(): boolean {
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasRipgrep = canRunRipgrep();

const workspaceDir = path.join(
  os.tmpdir(),
  `cliIdeTest-${process.env.VITEST_POOL_ID ?? "0"}`,
);

function fileUriOf(relativePath: string): string {
  return pathToFileURL(path.join(workspaceDir, relativePath)).href;
}

beforeEach(() => {
  fs.rmSync(workspaceDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, "a.txt"),
    "line1\nline2\nline3\nline4\n",
  );
  fs.writeFileSync(
    path.join(workspaceDir, "src", "needle.ts"),
    "export const needle = 1;\n",
  );
});

afterAll(() => {
  fs.rmSync(workspaceDir, { recursive: true, force: true });
});

describe("CliIde", () => {
  const ide = new CliIde(workspaceDir);

  it("returns the workspace as a file:// URI", async () => {
    const [dir] = await ide.getWorkspaceDirs();
    expect(dir).toBe(pathToFileURL(workspaceDir).href);
  });

  it("reads a 0-based inclusive line range", async () => {
    const content = await ide.readRangeInFile(fileUriOf("a.txt"), {
      start: { line: 1, character: 0 },
      end: { line: 2, character: 2_147_483_647 },
    });
    expect(content).toBe("line2\nline3");
  });

  it("clamps a range that runs past the end of the file", async () => {
    const content = await ide.readRangeInFile(fileUriOf("a.txt"), {
      start: { line: 2, character: 0 },
      end: { line: 99, character: 0 },
    });
    expect(content).toBe("line3\nline4\n");
  });

  it("reports no git root or branch outside a repository", async () => {
    await expect(ide.getGitRootPath(workspaceDir)).resolves.toBeUndefined();
    await expect(ide.getBranch(workspaceDir)).resolves.toBe("");
  });

  describe("search via ripgrep", () => {
    it.runIf(hasRipgrep)(
      "lists matching files with ./ prefixes for getSearchResults",
      async () => {
        const results = await ide.getSearchResults("needle", 10);
        expect(results.split(/\r?\n/)).toContain(
          `.${path.sep}src${path.sep}needle.ts`,
        );
      },
    );

    it.runIf(hasRipgrep)(
      "honors maxResults and de-duplicates getSearchResults",
      async () => {
        const results = await ide.getSearchResults("needle", 1);
        expect(results.split(/\r?\n/).filter(Boolean).length).toBe(1);
      },
    );

    it.runIf(hasRipgrep)(
      "returns file paths for getFileResults with the glob pattern",
      async () => {
        const results = await ide.getFileResults("*.ts", 10);
        expect(results.some((entry) => entry.endsWith("needle.ts"))).toBe(true);
      },
    );

    it.runIf(hasRipgrep)("caps getFileResults at maxResults", async () => {
      const results = await ide.getFileResults("*", 1);
      expect(results.length).toBe(1);
    });

    it.runIf(!hasRipgrep)(
      "surfaces a ripgrep-missing error instead of a misleading ENOENT",
      async () => {
        await expect(ide.getSearchResults("needle", 10)).rejects.toThrow(
          /ripgrep/,
        );
      },
    );

    it("rejects a missing search directory before spawning ripgrep", async () => {
      const missing = pathToFileURL(path.join(workspaceDir, "nope")).href;
      await expect(ide.getSearchResults("needle", 10, missing)).rejects.toThrow(
        /dirpath/,
      );
    });
  });

  describe("trimIncompleteLastLine", () => {
    it("drops the trailing partial line", () => {
      expect(trimIncompleteLastLine("a\nb\nc-partia")).toBe("a\nb");
    });

    it("returns an empty string when no newline exists yet", () => {
      expect(trimIncompleteLastLine("partial")).toBe("");
    });

    it("keeps content intact when it already ends with a newline", () => {
      expect(trimIncompleteLastLine("a\nb\n")).toBe("a\nb");
    });
  });
});
