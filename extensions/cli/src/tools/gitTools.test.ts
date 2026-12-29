// File name: gitTools.test.ts
// © 2026 Schwarzemona All rights reserved.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { CliIde } from "../coreBridge/cliIde.js";

import {
  buildGitReadTools,
  buildGitWriteTools,
  isGitWorkspace,
} from "./gitTools.js";
import type { Tool } from "./types.js";

function canRunGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasGit = canRunGit();

const repoDir = path.join(
  os.tmpdir(),
  `cliGitToolsTest-${process.env.VITEST_POOL_ID ?? "0"}`,
);

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "CLI Test",
  GIT_AUTHOR_EMAIL: "cli-test@example.com",
  GIT_COMMITTER_NAME: "CLI Test",
  GIT_COMMITTER_EMAIL: "cli-test@example.com",
  GIT_TERMINAL_PROMPT: "0",
};

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    env: gitEnv,
  });
}

function byName(tools: Tool[], name: string): Tool {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`tool not found: ${name}`);
  }
  return tool;
}

const originalGitEnv = {
  GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME,
  GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL,
  GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME,
  GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL,
};

beforeEach(() => {
  // コミット同一性は subprocess の env 継承に依存するため process.env 側にも置く
  Object.assign(process.env, gitEnv);
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.mkdirSync(repoDir, { recursive: true });
  git(["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(repoDir, "a.txt"), "one\n");
  git(["add", "a.txt"]);
  git(["commit", "-q", "-m", "chore: init"]);
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalGitEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

afterAll(() => {
  fs.rmSync(repoDir, { recursive: true, force: true });
});

describe("git-backed CLI tools", () => {
  const ide = new CliIde(repoDir);
  const readTools = buildGitReadTools(ide);
  const writeTools = buildGitWriteTools(ide);

  it("registers the five read and four write git tools", () => {
    expect(readTools.map((tool) => tool.name)).toEqual([
      "GitStatus",
      "GitLog",
      "GitDiff",
      "GitShow",
      "GitBranch",
    ]);
    expect(writeTools.map((tool) => tool.name)).toEqual([
      "GitCheckout",
      "GitCommit",
      "GitPull",
      "GitPush",
    ]);
    for (const tool of readTools) {
      expect(tool.readonly).toBe(true);
    }
    for (const tool of writeTools) {
      expect(tool.readonly).toBe(false);
    }
  });

  it("detects a git workspace only inside a repository", () => {
    expect(isGitWorkspace(repoDir)).toBe(true);
    const nonRepo = path.join(repoDir, "..", `not-a-repo-${Date.now()}`);
    fs.mkdirSync(nonRepo, { recursive: true });
    expect(isGitWorkspace(nonRepo)).toBe(false);
    fs.rmSync(nonRepo, { recursive: true, force: true });
  });

  describe("GitStatus", () => {
    it.runIf(hasGit)("reports the branch and clean tree", async () => {
      const output = await byName(readTools, "GitStatus").run({});
      expect(output).toContain("## main");
    });

    it.runIf(hasGit)("lists an untracked file", async () => {
      fs.writeFileSync(path.join(repoDir, "new.txt"), "x\n");
      const output = await byName(readTools, "GitStatus").run({});
      expect(output).toContain("?? new.txt");
    });
  });

  describe("GitLog", () => {
    it.runIf(hasGit)("shows committed subjects", async () => {
      const output = await byName(readTools, "GitLog").run({ limit: 5 });
      expect(output).toContain("chore: init");
    });

    it.runIf(hasGit)(
      "rejects a ref containing shell metacharacters",
      async () => {
        await expect(
          byName(readTools, "GitLog").run({ ref: "; rm -rf /" }),
        ).rejects.toThrow(/ref/);
      },
    );
  });

  describe("GitDiff", () => {
    it.runIf(hasGit)("shows working tree changes", async () => {
      fs.writeFileSync(path.join(repoDir, "a.txt"), "one\ntwo\n");
      const output = await byName(readTools, "GitDiff").run({});
      expect(output).toContain("+two");
    });

    it.runIf(hasGit)("reports no changes for a clean tree", async () => {
      const output = await byName(readTools, "GitDiff").run({});
      expect(output).toContain("差分はありません");
    });
  });

  describe("GitShow", () => {
    it.runIf(hasGit)("reads the committed version of a file", async () => {
      fs.writeFileSync(path.join(repoDir, "a.txt"), "edited\n");
      const output = await byName(readTools, "GitShow").run({
        filepath: "a.txt",
      });
      expect(output).toContain("one");
    });
  });

  describe("GitBranch", () => {
    it.runIf(hasGit)("lists branches", async () => {
      git(["branch", "feature/x"]);
      const output = await byName(readTools, "GitBranch").run({});
      expect(output).toContain("main");
      expect(output).toContain("feature/x");
    });
  });

  describe("GitCommit", () => {
    it.runIf(hasGit)("commits tracked changes", async () => {
      fs.writeFileSync(path.join(repoDir, "a.txt"), "one\ntwo\n");
      const output = await byName(writeTools, "GitCommit").run({
        message: "docs: add second line",
      });
      expect(output).toContain("docs: add second line");
      expect(git(["log", "-1", "--pretty=%s"]).trim()).toBe(
        "docs: add second line",
      );
    });

    it.runIf(hasGit)(
      "refuses to commit untracked files without paths",
      async () => {
        fs.writeFileSync(path.join(repoDir, "loose.txt"), "x\n");
        await expect(
          byName(writeTools, "GitCommit").run({ message: "chore: loose" }),
        ).rejects.toThrow(/paths/);
      },
    );
  });

  describe("GitCheckout", () => {
    it.runIf(hasGit)("creates and switches to a new branch", async () => {
      const output = await byName(writeTools, "GitCheckout").run({
        ref: "feature/y",
        create: true,
      });
      expect(output).toContain("feature/y");
      expect(git(["rev-parse", "--abbrev-ref", "HEAD"]).trim()).toBe(
        "feature/y",
      );
    });
  });

  describe("GitPush", () => {
    it.runIf(hasGit)(
      "surfaces the missing remote as a readable error",
      async () => {
        await expect(byName(writeTools, "GitPush").run({})).rejects.toThrow();
      },
    );
  });
});
