// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChatCompletionTool } from "openai/resources.mjs";
import { describe, expect, it } from "vitest";

import { getToolFunction } from "../util/chatCompletionTools.js";

import { applyChatCompletionToolOverrides } from "./applyToolOverrides.js";

describe("applyChatCompletionToolOverrides", () => {
  const mockTools: ChatCompletionTool[] = [
    {
      type: "function",
      function: { name: "read_file", description: "Read a file" },
    },
    {
      type: "function",
      function: { name: "write_file", description: "Write a file" },
    },
  ];

  it("returns tools unchanged when no overrides", () => {
    expect(applyChatCompletionToolOverrides(mockTools, undefined)).toEqual(
      mockTools,
    );
    expect(applyChatCompletionToolOverrides(mockTools, {})).toEqual(mockTools);
  });

  it("applies description override", () => {
    const result = applyChatCompletionToolOverrides(mockTools, {
      read_file: { description: "Custom read description" },
    });
    expect(getToolFunction(result[0]).description).toBe(
      "Custom read description",
    );
    expect(getToolFunction(result[1]).description).toBe("Write a file");
  });

  it("filters out disabled tools", () => {
    const result = applyChatCompletionToolOverrides(mockTools, {
      read_file: { disabled: true },
    });
    expect(result).toHaveLength(1);
    expect(getToolFunction(result[0]).name).toBe("write_file");
  });

  it("handles multiple overrides", () => {
    const result = applyChatCompletionToolOverrides(mockTools, {
      read_file: { description: "Custom read" },
      write_file: { description: "Custom write" },
    });
    expect(getToolFunction(result[0]).description).toBe("Custom read");
    expect(getToolFunction(result[1]).description).toBe("Custom write");
  });

  it("ignores overrides for non-existent tools", () => {
    const result = applyChatCompletionToolOverrides(mockTools, {
      non_existent_tool: { description: "Should be ignored" },
    });
    expect(result).toEqual(mockTools);
  });

  it("does not mutate original tools", () => {
    const originalDescription = getToolFunction(mockTools[0]).description;
    applyChatCompletionToolOverrides(mockTools, {
      read_file: { description: "Modified description" },
    });
    expect(getToolFunction(mockTools[0]).description).toBe(originalDescription);
  });
});
