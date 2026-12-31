// File name: requestRule.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { RuleWithSource } from "core/index.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { describe, expect, it, vi } from "vitest";

import { serviceContainer } from "../services/ServiceContainer.js";

import {
  buildRequestRuleTool,
  getCliRules,
  isRequestableRule,
  requestRuleTool,
  toRuleWithSource,
} from "./requestRule.js";

vi.mock("../services/ServiceContainer.js", () => ({
  serviceContainer: {
    isReady: vi.fn(),
    getSync: vi.fn(),
  },
}));

vi.mock("../systemMessage.js", () => ({
  loadMarkdownRulesWithMetadata: vi.fn(() => []),
}));

const agentRule: RuleWithSource = {
  name: "Agent Rule 1",
  description: "First agent-requested rule",
  source: "rules-block",
  rule: "Use consistent formatting",
  alwaysApply: false,
  sourceFile: "/path/to/agent-rule1.md",
};

const alwaysApplyRule: RuleWithSource = {
  name: "Always Apply Rule",
  description: "This rule always applies",
  source: "default-chat",
  rule: "Always use semicolons",
  alwaysApply: true,
  sourceFile: "/path/to/rule1.md",
};

describe("toRuleWithSource", () => {
  it("converts named RuleObjects and skips string rules", () => {
    const result = toRuleWithSource([
      "plain string rule",
      {
        name: "Named Rule",
        rule: "Do the thing",
        description: "desc",
        alwaysApply: false,
        sourceFile: "/path/to/named.md",
      },
    ]);

    expect(result).toEqual([
      {
        name: "Named Rule",
        rule: "Do the thing",
        description: "desc",
        globs: undefined,
        regex: undefined,
        alwaysApply: false,
        invokable: undefined,
        sourceFile: "/path/to/named.md",
        source: "rules-block",
      },
    ]);
  });

  it("returns an empty array for an empty input", () => {
    expect(toRuleWithSource([])).toEqual([]);
  });
});

describe("isRequestableRule", () => {
  it("accepts only alwaysApply:false rules without globs", () => {
    expect(isRequestableRule(agentRule)).toBe(true);
    expect(isRequestableRule(alwaysApplyRule)).toBe(false);
    expect(isRequestableRule({ ...agentRule, globs: "**/*.ts" })).toBe(false);
    expect(isRequestableRule({ ...agentRule, alwaysApply: undefined })).toBe(
      false,
    );
  });
});

describe("buildRequestRuleTool", () => {
  it("lists only requestable rules in the description", async () => {
    const tool = await buildRequestRuleTool([agentRule, alwaysApplyRule]);
    expect(tool.name).toBe("RequestRule");
    expect(tool.description).toContain(
      "Agent Rule 1: First agent-requested rule",
    );
    expect(tool.description).not.toContain("Always Apply Rule");
  });

  it("returns the rule content for a known name", async () => {
    const tool = await buildRequestRuleTool([agentRule]);
    const result = await tool.run({ name: "Agent Rule 1" });
    expect(result).toContain("Use consistent formatting");
  });

  it("throws RuleNotFound for an unknown name", async () => {
    const tool = await buildRequestRuleTool([agentRule]);
    await expect(tool.run({ name: "Missing Rule" })).rejects.toMatchObject({
      reason: ContinueErrorReason.RuleNotFound,
    });
  });

  it("throws RuleNotFound when the rule has no sourceFile", async () => {
    const tool = await buildRequestRuleTool([
      { ...agentRule, sourceFile: undefined },
    ]);
    await expect(tool.run({ name: "Agent Rule 1" })).rejects.toBeInstanceOf(
      ContinueError,
    );
  });

  it("preprocess previews the requested rule name", async () => {
    const tool = await buildRequestRuleTool([agentRule]);
    const result = await tool.preprocess!({ name: "Agent Rule 1" });
    expect(result.args.name).toBe("Agent Rule 1");
    expect(result.preview?.[0]?.content).toContain("Agent Rule 1");
  });
});

describe("requestRuleTool", () => {
  it("returns undefined when no requestable rule exists", async () => {
    vi.mocked(serviceContainer.isReady).mockReturnValue(false);
    const { loadMarkdownRulesWithMetadata } =
      await import("../systemMessage.js");
    vi.mocked(loadMarkdownRulesWithMetadata).mockReturnValue([]);

    await expect(requestRuleTool()).resolves.toBeUndefined();
  });

  it("getCliRules falls back to markdown rules when CONFIG is not ready", async () => {
    vi.mocked(serviceContainer.isReady).mockReturnValue(false);
    const { loadMarkdownRulesWithMetadata } =
      await import("../systemMessage.js");
    vi.mocked(loadMarkdownRulesWithMetadata).mockReturnValue([
      {
        name: "Markdown Rule",
        rule: "From markdown",
        alwaysApply: false,
        sourceFile: "/path/to/markdown.md",
      },
    ]);

    expect(getCliRules()).toEqual([
      expect.objectContaining({ name: "Markdown Rule", source: "rules-block" }),
    ]);
  });
});
