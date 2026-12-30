// File name: localBlocks.test.ts
// © 2026 Schwarzemona All rights reserved.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  getLocalBlockDirs,
  getLocalBlockPackageIdentifiers,
} from "./localBlocks.js";

let tmpRoot: string;
let workspaceDir: string;
let continueHome: string;

function writeBlock(dir: string, filename: string, content: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content, "utf-8");
  return filePath;
}

describe("localBlocks", () => {
  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cli-local-blocks-"));
    workspaceDir = path.join(tmpRoot, "workspace");
    continueHome = path.join(tmpRoot, ".continue-home");
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("loads yaml block files from workspace and global block directories", () => {
    writeBlock(
      path.join(workspaceDir, ".continue", "models"),
      "workspace-model.yaml",
      "name: workspace-model\nversion: 1.0.0\nschema: v1\nmodels: []\n",
    );
    writeBlock(
      path.join(continueHome, "models"),
      "global-model.yml",
      "name: global-model\nversion: 1.0.0\nschema: v1\nmodels: []\n",
    );
    writeBlock(
      path.join(continueHome, "prompts"),
      "review.yaml",
      "name: review\nversion: 1.0.0\nschema: v1\nprompts: []\n",
    );

    const identifiers = getLocalBlockPackageIdentifiers({
      cwd: workspaceDir,
      continueHome,
    });

    expect(identifiers).toHaveLength(3);
    expect(identifiers.every((id) => id.uriType === "file")).toBe(true);

    const [first, second, third] = identifiers as Extract<
      (typeof identifiers)[number],
      { uriType: "file" }
    >[];

    // workspace 側が先に並ぶ(core と同じ順序)
    expect(first.fileUri).toContain(path.join(".continue", "models"));
    expect(first.content).toContain("name: workspace-model");
    expect(second.fileUri).toContain(path.join("models", "global-model.yml"));
    expect(second.content).toContain("name: global-model");
    expect(third.fileUri).toContain(path.join("prompts", "review.yaml"));
  });

  test("ignores non-yaml files and loads nested yaml files recursively", () => {
    writeBlock(
      path.join(continueHome, "rules"),
      "rule.md",
      "---\nname: md-rule\n---\ncontent\n",
    );
    writeBlock(path.join(continueHome, "models"), "not-a-block.json", "{}");
    writeBlock(
      path.join(continueHome, "models", "nested"),
      "deeper.yaml",
      "name: deeper\nversion: 1.0.0\nschema: v1\nmodels: []\n",
    );

    const identifiers = getLocalBlockPackageIdentifiers({
      cwd: workspaceDir,
      continueHome,
    });

    expect(identifiers).toHaveLength(1);
    expect(identifiers[0]).toMatchObject({
      uriType: "file",
      fileUri: path.join(continueHome, "models", "nested", "deeper.yaml"),
    });
  });

  test("deduplicates the same file reached from both directories", () => {
    writeBlock(
      path.join(workspaceDir, ".continue", "models"),
      "only-model.yaml",
      "name: only-model\nversion: 1.0.0\nschema: v1\nmodels: []\n",
    );

    // continueHome が workspace の .continue を指す場合は同一実パスになる
    const identifiers = getLocalBlockPackageIdentifiers({
      cwd: workspaceDir,
      continueHome: path.join(workspaceDir, ".continue"),
    });

    expect(identifiers).toHaveLength(1);
  });

  test("returns an empty list when no block directories exist", () => {
    const identifiers = getLocalBlockPackageIdentifiers({
      cwd: workspaceDir,
      continueHome,
    });

    expect(identifiers).toEqual([]);
  });

  test("scans every block type in workspace then global order", () => {
    const dirs = getLocalBlockDirs("models", {
      cwd: workspaceDir,
      continueHome,
    });

    expect(dirs).toEqual([
      path.join(workspaceDir, ".continue", "models"),
      path.join(continueHome, "models"),
    ]);
  });
});
