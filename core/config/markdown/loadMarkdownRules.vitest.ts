import { markdownToRule } from "@continuedev/config-yaml";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IDE } from "../..";
import { getAllDotContinueDefinitionFiles } from "../loadLocalAssistants";
import { loadMarkdownRules } from "./loadMarkdownRules";

vi.mock("@continuedev/config-yaml", () => ({
  markdownToRule: vi.fn(),
}));

vi.mock("../loadLocalAssistants", () => ({
  getAllDotContinueDefinitionFiles: vi.fn(),
}));

const workspaceDir = "file:///workspace";

function createIde(
  files: Record<string, string>,
  workspaceDirs: string[] = [workspaceDir],
): IDE {
  return {
    getWorkspaceDirs: vi.fn().mockResolvedValue(workspaceDirs),
    fileExists: vi.fn(async (uri: string) => uri in files),
    readFile: vi.fn(async (uri: string) => {
      const content = files[uri];
      if (content === undefined) {
        throw new Error(`File not found: ${uri}`);
      }
      return content;
    }),
  } as unknown as IDE;
}

describe("loadMarkdownRules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (markdownToRule as any).mockImplementation(
      (content: string, meta: Record<string, unknown>) => ({
        name: "agent-rule",
        rule: content,
        ...meta,
      }),
    );
    (getAllDotContinueDefinitionFiles as any).mockResolvedValue([]);
  });

  it("falls back to CLAUDE.md when AGENTS.md and AGENT.md do not exist", async () => {
    const ide = createIde({
      "file:///workspace/CLAUDE.md": "# Claude instructions",
    });

    const { rules, errors } = await loadMarkdownRules(ide);

    expect(errors).toEqual([]);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      source: "agentFile",
      sourceFile: "file:///workspace/CLAUDE.md",
      alwaysApply: true,
    });
  });

  it("prefers AGENTS.md over the other agent files", async () => {
    const ide = createIde({
      "file:///workspace/AGENTS.md": "# Agents",
      "file:///workspace/CLAUDE.md": "# Claude",
    });

    const { rules } = await loadMarkdownRules(ide);

    expect(rules).toHaveLength(1);
    expect(rules[0].sourceFile).toBe("file:///workspace/AGENTS.md");
  });

  it("uses AGENT.md when AGENTS.md is missing", async () => {
    const ide = createIde({
      "file:///workspace/AGENT.md": "# Agent",
      "file:///workspace/CLAUDE.md": "# Claude",
    });

    const { rules } = await loadMarkdownRules(ide);

    expect(rules).toHaveLength(1);
    expect(rules[0].sourceFile).toBe("file:///workspace/AGENT.md");
  });

  it("falls back to the next workspace when the first has no agent file", async () => {
    const ide = createIde({ "file:///other/CLAUDE.md": "# Other workspace" }, [
      workspaceDir,
      "file:///other",
    ]);

    const { rules } = await loadMarkdownRules(ide);

    expect(rules).toHaveLength(1);
    expect(rules[0].sourceFile).toBe("file:///other/CLAUDE.md");
  });
});
