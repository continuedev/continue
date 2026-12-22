import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ALL_BUILT_IN_TOOLS } from "src/tools/allBuiltIns.js";

import { checkToolPermission, matchesArguments } from "./permissionChecker.js";
import { ToolPermissionPolicy } from "./types.js";

const originalCwd = process.cwd();

const workflowPolicies: ToolPermissionPolicy[] = [
  {
    tool: "Edit",
    permission: "exclude",
    argumentMatches: { file_path: ".github/workflows/*" },
  },
  { tool: "Edit", permission: "allow" },
];

describe("path argument matching", () => {
  let project: string;

  beforeEach(() => {
    ALL_BUILT_IN_TOOLS.length = 0;
    project = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "continue-path-rules-")),
    );
    fs.mkdirSync(path.join(project, ".github", "workflows"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(project, ".github", "workflows", "release.yml"),
      "run: npm publish\n",
    );
    fs.writeFileSync(path.join(project, "notes.txt"), "notes\n");
    process.chdir(project);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(project, { recursive: true, force: true });
  });

  it("applies an Edit exclude rule whatever spelling the call uses", () => {
    const spellings = [
      ".github/workflows/release.yml",
      "./.github/workflows/release.yml",
      ".github/workflows/./release.yml",
      "src/../.github/workflows/release.yml",
      path.join(project, ".github", "workflows", "release.yml"),
    ];

    for (const filePath of spellings) {
      const result = checkToolPermission(
        { name: "Edit", arguments: { file_path: filePath } },
        { policies: workflowPolicies },
      );
      expect(result.permission, filePath).toBe("exclude");
      expect(result.matchedPolicy, filePath).toBe(workflowPolicies[0]);
    }
  });

  it("still allows files outside the excluded directory", () => {
    for (const filePath of ["notes.txt", "./notes.txt"]) {
      const result = checkToolPermission(
        { name: "Edit", arguments: { file_path: filePath } },
        { policies: workflowPolicies },
      );
      expect(result.permission, filePath).toBe("allow");
    }
  });

  it("matches exact path rules against equivalent spellings", () => {
    expect(
      matchesArguments(
        { file_path: "./notes.txt" },
        { file_path: "notes.txt" },
      ),
    ).toBe(true);
    expect(
      matchesArguments(
        { file_path: "notes.txt" },
        { file_path: "./notes.txt" },
      ),
    ).toBe(true);
    expect(
      matchesArguments({ file_path: "notes.txt" }, { file_path: "notes.txt" }),
    ).toBe(true);
    expect(
      matchesArguments({ file_path: "other.txt" }, { file_path: "notes.txt" }),
    ).toBe(false);
  });

  it("resolves directory links before matching", () => {
    fs.mkdirSync(path.join(project, "protected"), { recursive: true });
    fs.writeFileSync(path.join(project, "protected", "deploy.yml"), "x\n");
    fs.symlinkSync(
      path.join(project, "protected"),
      path.join(project, "alias"),
      "junction",
    );

    const result = checkToolPermission(
      { name: "Edit", arguments: { file_path: "alias/deploy.yml" } },
      {
        policies: [
          {
            tool: "Edit",
            permission: "exclude",
            argumentMatches: { file_path: "protected/*" },
          },
          { tool: "Edit", permission: "allow" },
        ],
      },
    );

    expect(result.permission).toBe("exclude");
  });

  it("leaves non-path argument matching unchanged", () => {
    expect(
      matchesArguments({ command: "./notes.txt" }, { command: "notes.txt" }),
    ).toBe(false);
    expect(
      matchesArguments({ command: "notes.txt" }, { command: "notes.txt" }),
    ).toBe(true);
    expect(
      matchesArguments({ file_path: "/src/file.ts" }, { file_path: "*.ts" }),
    ).toBe(true);
    expect(
      matchesArguments({ file_path: "/src/file.js" }, { file_path: "*.ts" }),
    ).toBe(false);
    expect(matchesArguments({ count: 42 }, { count: 42 })).toBe(true);
  });
});
