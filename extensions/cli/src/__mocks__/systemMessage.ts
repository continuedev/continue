// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { vi } from "vitest";

export const constructSystemMessage = vi
  .fn<() => Promise<string>>()
  .mockResolvedValue(
    "You are an agent in the Continue CLI. Given the user's prompt, you should use the tools available to you to answer the user's question.",
  );

export const loadMarkdownRulesWithMetadata = vi
  .fn<() => any[]>()
  .mockReturnValue([]);
