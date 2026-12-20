import { describe, expect, it, vi } from "vitest";
import type { IDE } from "../..";
import { loadMarkdownRules } from "./loadMarkdownRules";

vi.mock("../loadLocalAssistants", () => ({
  getAllDotContinueDefinitionFiles: async () => [],
}));

function createIde(
  files: Record<string, string>,
  dirs = ["file:///workspace"],
) {
  const ide: Pick<IDE, "getWorkspaceDirs" | "fileExists" | "readFile"> = {
    getWorkspaceDirs: async () => dirs,
    fileExists: async (uri) => Object.hasOwn(files, uri),
    readFile: async (uri) => files[uri],
  };
  return ide as IDE;
}

describe("loadMarkdownRules", () => {
  it.each([
    ["AGENTS.md", "AGENT.md", "CLAUDE.md"],
    ["AGENT.md", "CLAUDE.md"],
    ["CLAUDE.md"],
  ])("selects %s as the first available file", async (...names) => {
    const files = Object.fromEntries(
      names.map((name) => [`file:///workspace/${name}`, `# ${name}`]),
    );
    const { rules, errors } = await loadMarkdownRules(createIde(files));
    expect(errors).toEqual([]);
    expect(rules).toMatchObject([
      {
        rule: `# ${names[0]}`,
        source: "agentFile",
        sourceFile: `file:///workspace/${names[0]}`,
        alwaysApply: true,
      },
    ]);
  });

  it("uses only the first workspace with an agent file", async () => {
    const ide = createIde(
      {
        "file:///second/CLAUDE.md": "# Second",
        "file:///third/AGENTS.md": "# Third",
      },
      ["file:///first", "file:///second", "file:///third"],
    );
    const { rules } = await loadMarkdownRules(ide);
    expect(rules.map((rule) => rule.sourceFile)).toEqual([
      "file:///second/CLAUDE.md",
    ]);
  });

  it("continues after an unreadable file", async () => {
    const ide = createIde({
      "file:///workspace/AGENTS.md": "# First",
      "file:///workspace/AGENT.md": "# Second",
    });
    vi.spyOn(ide, "readFile").mockRejectedValueOnce(new Error("Cannot read"));

    const { rules } = await loadMarkdownRules(ide);
    expect(rules.map((rule) => rule.rule)).toEqual(["# Second"]);
  });
});
