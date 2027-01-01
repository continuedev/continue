// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: skills.test.ts
// © 2026 Schwarzemona All rights reserved.
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Skill } from "../util/loadMarkdownSkills.js";

import { skillsTool } from "./skills.js";

vi.mock("../util/loadMarkdownSkills.js");
vi.mock("../util/logger.js");
vi.mock("core/config/markdown/loadMarkdownSkills.js", async () => {
  const actual = await vi.importActual<
    typeof import("core/config/markdown/loadMarkdownSkills.js")
  >("core/config/markdown/loadMarkdownSkills.js");

  return {
    ...actual,
    loadMarkdownSkills: vi.fn(),
  };
});

const mockSkills: Skill[] = [
  {
    name: "test-skill",
    description: "A test skill",
    path: "/path/to/skill",
    content: "Skill content here",
    files: [],
  },
  {
    name: "skill-with-files",
    description: "Skill with extra files",
    path: "/path/to/skill2",
    content: "Another skill",
    files: ["/path/to/file1.ts", "/path/to/file2.ts"],
  },
];

describe("skillsTool", () => {
  beforeEach(async () => {
    vi.clearAllMocks();

    const cliLoader = await import("../util/loadMarkdownSkills.js");
    vi.mocked(cliLoader.loadMarkdownSkills).mockResolvedValue({
      skills: mockSkills,
      errors: [],
    });

    const coreLoader =
      await import("core/config/markdown/loadMarkdownSkills.js");
    vi.mocked(coreLoader.loadMarkdownSkills).mockResolvedValue({
      skills: mockSkills as never,
      errors: [],
    });
  });

  it("should include skill names in description", async () => {
    const tool = await skillsTool();
    expect(tool.description).toContain("test-skill");
    expect(tool.description).toContain("skill-with-files");
  });

  describe("preprocess", () => {
    it("should return preview with skill name", async () => {
      const tool = await skillsTool();
      const result = await tool.preprocess!({ skillName: "test-skill" });
      expect(result.preview).toEqual([
        { type: "text", content: "Reading skill: test-skill" },
      ]);
      expect(result.args.skillName).toBe("test-skill");
    });

    it("should accept legacy skill_name arg", async () => {
      const tool = await skillsTool();
      const result = await tool.preprocess!({ skill_name: "test-skill" });
      expect(result.args.skillName).toBe("test-skill");
    });
  });

  describe("run", () => {
    it("should return skill content when found", async () => {
      const tool = await skillsTool();
      const result = await tool.run({ skillName: "test-skill" });
      expect(result).toContain("test-skill");
      expect(result).toContain("Skill content here");
    });

    it("should include files when skill has files", async () => {
      const tool = await skillsTool();
      const result = await tool.run({ skillName: "skill-with-files" });
      expect(result).toContain("サポートファイル");
      expect(result).toContain("/path/to/file1.ts");
    });

    it("should throw ContinueError when skill not found", async () => {
      const tool = await skillsTool();
      const error = await tool
        .run({ skillName: "nonexistent" })
        .catch((e) => e);
      expect(error).toBeInstanceOf(ContinueError);
      expect(error.reason).toBe(ContinueErrorReason.SkillNotFound);
      expect(error.message).toContain("nonexistent");
    });
  });
});
