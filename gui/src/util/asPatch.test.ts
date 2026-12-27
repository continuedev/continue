import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { asPatch, type PatchFile } from "./asPatch";

const repos: string[] = [];

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    stdio: "pipe",
  });
}

/** Writes the "before" side into a new repository, applies the patch. */
function applyToRepo(files: PatchFile[]) {
  const repo = mkdtempSync(join(tmpdir(), "as-patch-"));
  repos.push(repo);
  git(repo, "init", "-q");
  for (const file of files) {
    if (file.before === null) continue;
    const path = join(repo, file.oldPath ?? file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.before);
  }
  const patchDir = mkdtempSync(join(tmpdir(), "as-patch-diff-"));
  repos.push(patchDir);
  const patchFile = join(patchDir, "change.patch");
  writeFileSync(patchFile, asPatch(files));
  git(repo, "apply", "--check", patchFile);
  git(repo, "apply", patchFile);
  for (const file of files) {
    const path = join(repo, file.path);
    if (file.after === null) {
      expect(existsSync(path)).toBe(false);
    } else {
      expect(readFileSync(path, "utf8")).toBe(file.after);
    }
    if (file.oldPath && file.oldPath !== file.path) {
      expect(existsSync(join(repo, file.oldPath))).toBe(false);
    }
  }
}

afterEach(() => {
  for (const repo of repos.splice(0)) {
    rmSync(repo, { recursive: true, force: true });
  }
});

const TEN = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") + "\n";

const CASES: Record<string, PatchFile[]> = {
  "two hunks": [
    {
      path: "src/a.ts",
      before: TEN,
      after: TEN.replace("line 2\n", "two\n").replace(
        "line 25\n",
        "25\nmore\n",
      ),
    },
  ],
  "CRLF lines": [
    { path: "a.txt", before: "a\r\nb\r\nc\r\n", after: "a\r\nB\r\nc\r\n" },
  ],
  "CRLF without a final newline": [
    { path: "a.txt", before: "a\r\nb", after: "a\r\nc" },
  ],
  "no newline on either side": [
    { path: "a.txt", before: "a\nb", after: "a\nc" },
  ],
  "final newline removed": [{ path: "a.txt", before: "a\nb\n", after: "a\nb" }],
  "final newline added": [{ path: "a.txt", before: "a\nb", after: "a\nb\n" }],
  "new file": [
    { path: "docs/new.md", before: null, after: "# Title\n\ntext\n" },
  ],
  "new CRLF file without a final newline": [
    { path: "new.txt", before: null, after: "a\r\nb" },
  ],
  "new empty file": [{ path: "empty", before: null, after: "" }],
  "deleted file": [{ path: "old/gone.txt", before: "a\nb\n", after: null }],
  "deleted empty file": [{ path: "empty", before: "", after: null }],
  "an empty file filled": [{ path: "e.txt", before: "", after: "x\n" }],
  "a file emptied": [{ path: "e.txt", before: "x\n", after: "" }],
  "a rename alone": [
    { oldPath: "a.txt", path: "dir/b.txt", before: "a\n", after: "a\n" },
  ],
  "a rename with an edit": [
    { oldPath: "a.txt", path: "b.txt", before: "a\nb\n", after: "a\nc\n" },
  ],
  "spaces and non-ASCII in the name": [
    { path: "my dir/café notes.txt", before: "a\n", after: "b\n" },
  ],
  "several files": [
    { path: "a.txt", before: "a\n", after: "b\n" },
    { path: "new file.txt", before: null, after: "n\n" },
    { path: "gone.txt", before: "g\n", after: null },
  ],
};

describe("asPatch, applied by git", () => {
  it.each(Object.entries(CASES))("%s", (_name, files) => {
    applyToRepo(files);
  });
});

describe("asPatch, the text", () => {
  it("has git's headers with repository-relative names", () => {
    const patch = asPatch([{ path: "src/a.ts", before: "a\n", after: "b\n" }]);
    expect(patch).toBe(
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n",
    );
  });

  it("says which line has no newline", () => {
    expect(asPatch([{ path: "a", before: null, after: "x" }])).toBe(
      "diff --git a/a b/a\nnew file mode 100644\n--- /dev/null\n+++ b/a\n@@ -0,0 +1,1 @@\n+x\n\\ No newline at end of file\n",
    );
  });

  it("quotes a name that a header cannot hold", () => {
    expect(
      asPatch([{ path: 'a"b\tc', before: "a\n", after: "b\n" }]),
    ).toContain('diff --git "a/a\\"b\\tc" "b/a\\"b\\tc"\n');
  });

  it("is empty when nothing changed", () => {
    expect(asPatch([{ path: "a", before: "x", after: "x" }])).toBe("");
    expect(asPatch([])).toBe("");
  });
});
