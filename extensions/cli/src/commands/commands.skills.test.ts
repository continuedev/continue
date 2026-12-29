// File name: commands.skills.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { AssistantConfig } from "@continuedev/sdk";
import { describe, expect, it, vi } from "vitest";

import { getAllSlashCommands } from "./commands.js";

// スキルが実際に存在する状態を作り込み、/ の補完一覧へ出てこないことを確認する。
// スキル由来のコマンド名は `skill-<name>` 形式だったため、この形式の除外も併せて見る。
vi.mock("../util/loadMarkdownSkills.js", () => ({
  loadMarkdownSkills: vi.fn(async () => ({
    skills: [
      {
        name: "Test Skill",
        description: "A test skill",
        path: ".continue/skills/test-skill/SKILL.md",
        content: "skill body",
        files: [],
      },
    ],
    errors: [],
  })),
}));

describe("getAllSlashCommands and markdown skills", () => {
  const mockAssistant: AssistantConfig = {
    name: "test-assistant",
    version: "1.0.0",
  };

  it("should not include markdown skills in the slash command list", async () => {
    const commandNames = (await getAllSlashCommands(mockAssistant)).map(
      (cmd) => cmd.name,
    );

    expect(commandNames).not.toContain("skill-test-skill");
    expect(commandNames.some((name) => name.startsWith("skill-"))).toBe(false);
  });

  it("should keep the system commands that relate to skills", async () => {
    const commandNames = (await getAllSlashCommands(mockAssistant)).map(
      (cmd) => cmd.name,
    );

    expect(commandNames).toContain("skills");
    expect(commandNames).toContain("import-skill");
  });
});
