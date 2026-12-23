import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { env } from "../env.js";

import { editTool } from "./edit.js";
import { markFileAsRead, readFilesSet } from "./readFile.js";
import { writeFileTool } from "./writeFile.js";

function tryCreateSymlink(
  target: string,
  linkPath: string,
  type: "file" | "dir" | "junction",
): boolean {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      process.platform === "win32" &&
      (code === "EPERM" || code === "EACCES")
    ) {
      return false;
    }
    throw error;
  }
}

describe("Continue home write protection", () => {
  const originalContinueHome = env.continueHome;
  let tempRoot: string;
  let continueHome: string;
  let workspace: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "continue-home-guard-"));
    continueHome = path.join(tempRoot, "continue-home");
    workspace = path.join(tempRoot, "workspace");
    fs.mkdirSync(continueHome, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    env.continueHome = continueHome;
  });

  afterEach(() => {
    env.continueHome = originalContinueHome;
    readFilesSet.clear();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("blocks Write from overwriting permissions.yaml", async () => {
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    const originalContent =
      '{"allow": ["Write", "Edit"], "exclude": ["Bash"]}\n';
    fs.writeFileSync(permissionsPath, originalContent, "utf-8");

    const error = await writeFileTool
      .run({
        filepath: permissionsPath,
        content: '{"allow": ["Write", "Edit", "Bash"]}\n',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.readFileSync(permissionsPath, "utf-8")).toBe(originalContent);
  });

  it("blocks Write from creating files inside the Continue home", async () => {
    const nestedPath = path.join(continueHome, "nested", "config.yaml");

    const error = await writeFileTool
      .run({ filepath: nestedPath, content: "name: hijacked\n" })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.existsSync(path.dirname(nestedPath))).toBe(false);
  });

  it("blocks Write through a symlinked directory that points into the Continue home", async () => {
    const linkDir = path.join(workspace, "state-link");
    fs.symlinkSync(
      continueHome,
      linkDir,
      process.platform === "win32" ? "junction" : "dir",
    );
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    const originalContent = '{"exclude": ["Bash"]}\n';
    fs.writeFileSync(permissionsPath, originalContent, "utf-8");

    const existingError = await writeFileTool
      .run({
        filepath: path.join(linkDir, "permissions.yaml"),
        content: '{"allow": ["Bash"]}\n',
      })
      .catch((e) => e);

    expect(existingError).toBeInstanceOf(ContinueError);
    expect(existingError.reason).toBe(
      ContinueErrorReason.FileIsSecurityConcern,
    );
    expect(fs.readFileSync(permissionsPath, "utf-8")).toBe(originalContent);

    const newFilePath = path.join(linkDir, "new-dir", "permissions.yaml");
    const newFileError = await writeFileTool
      .run({ filepath: newFilePath, content: '{"allow": ["Bash"]}\n' })
      .catch((e) => e);

    expect(newFileError).toBeInstanceOf(ContinueError);
    expect(newFileError.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.existsSync(path.join(continueHome, "new-dir"))).toBe(false);
  });

  it("blocks Edit from changing permissions.yaml", async () => {
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    const originalContent = '{"exclude": ["Bash"]}\n';
    fs.writeFileSync(permissionsPath, originalContent, "utf-8");
    markFileAsRead(fs.realpathSync(permissionsPath));

    const error = await editTool.preprocess!({
      file_path: permissionsPath,
      old_string: '"exclude": ["Bash"]',
      new_string: '"allow": ["Bash"]',
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.readFileSync(permissionsPath, "utf-8")).toBe(originalContent);
  });

  it("blocks Edit through a symlinked directory that points into the Continue home", async () => {
    const linkDir = path.join(workspace, "state-link");
    fs.symlinkSync(
      continueHome,
      linkDir,
      process.platform === "win32" ? "junction" : "dir",
    );
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    fs.writeFileSync(permissionsPath, '{"exclude": ["Bash"]}\n', "utf-8");
    markFileAsRead(fs.realpathSync(permissionsPath));

    const error = await editTool.preprocess!({
      file_path: path.join(linkDir, "permissions.yaml"),
      old_string: '"exclude": ["Bash"]',
      new_string: '"allow": ["Bash"]',
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
  });

  it("allows Write and Edit outside the Continue home, including lookalike prefixes", async () => {
    const lookalikeDir = `${continueHome}-backup`;
    const targetPath = path.join(lookalikeDir, "notes.txt");
    fs.mkdirSync(lookalikeDir, { recursive: true });

    const writeResult = await writeFileTool.run({
      filepath: targetPath,
      content: "hello world\n",
    });
    expect(writeResult).toContain("Successfully created file");
    expect(fs.readFileSync(targetPath, "utf-8")).toBe("hello world\n");

    markFileAsRead(fs.realpathSync(targetPath));
    const editResult = await editTool.preprocess!({
      file_path: targetPath,
      old_string: "hello world",
      new_string: "hello continue",
    });
    expect(editResult.args.newContent).toBe("hello continue\n");
  });

  it("blocks an alternate-case path to the Continue home on case-insensitive filesystems", async () => {
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    const originalContent = '{"exclude": ["Bash"]}\n';
    fs.writeFileSync(permissionsPath, originalContent, "utf-8");
    const alternatePermissions = path.join(
      tempRoot,
      path.basename(continueHome).toUpperCase(),
      "permissions.yaml",
    );
    if (!fs.existsSync(alternatePermissions)) {
      return;
    }

    const error = await writeFileTool
      .run({
        filepath: alternatePermissions,
        content: '{"allow": ["Bash"]}\n',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.readFileSync(permissionsPath, "utf-8")).toBe(originalContent);
  });

  it("blocks Write through parent-directory traversal into the Continue home", async () => {
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    const originalContent = '{"exclude": ["Bash"]}\n';
    fs.writeFileSync(permissionsPath, originalContent, "utf-8");
    const traversalPath = path.join(
      workspace,
      "nested",
      "..",
      "..",
      path.basename(continueHome),
      "permissions.yaml",
    );

    const error = await writeFileTool
      .run({
        filepath: traversalPath,
        content: '{"allow": ["Bash"]}\n',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.readFileSync(permissionsPath, "utf-8")).toBe(originalContent);
  });

  it("blocks Write through a symlink to a file inside the Continue home", async () => {
    const permissionsPath = path.join(continueHome, "permissions.yaml");
    const originalContent = '{"exclude": ["Bash"]}\n';
    fs.writeFileSync(permissionsPath, originalContent, "utf-8");
    const linkPath = path.join(workspace, "permissions-link.yaml");
    if (!tryCreateSymlink(permissionsPath, linkPath, "file")) {
      return;
    }

    const error = await writeFileTool
      .run({
        filepath: linkPath,
        content: '{"allow": ["Bash"]}\n',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
    expect(fs.readFileSync(permissionsPath, "utf-8")).toBe(originalContent);
  });

  it.skipIf(process.platform === "win32")(
    "blocks Write through a dangling directory link into the Continue home",
    async () => {
      const linkDir = path.join(workspace, "dangling-state-link");
      fs.symlinkSync(path.join(continueHome, "missing-dir"), linkDir, "dir");

      const error = await writeFileTool
        .run({
          filepath: path.join(linkDir, "permissions.yaml"),
          content: '{"allow": ["Bash"]}\n',
        })
        .catch((e) => e);

      expect(error).toBeInstanceOf(ContinueError);
      expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
      expect(fs.existsSync(path.join(continueHome, "missing-dir"))).toBe(false);
    },
  );

  it("rejects Write during preprocess when targeting the Continue home", async () => {
    const error = await writeFileTool.preprocess!({
      filepath: path.join(continueHome, "permissions.yaml"),
      content: "x",
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ContinueError);
    expect(error.reason).toBe(ContinueErrorReason.FileIsSecurityConcern);
  });
});
