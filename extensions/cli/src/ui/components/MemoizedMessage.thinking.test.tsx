// File name: MemoizedMessage.thinking.test.tsx
// © 2026 Schwarzemona All rights reserved.
import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it } from "vitest";

import type { ChatHistoryItem } from "../../../../../core/index.js";

import { MemoizedMessage } from "./MemoizedMessage.js";

describe("MemoizedMessage - thinking role", () => {
  it("renders thinking message content with thinking bullet", () => {
    const historyItem: ChatHistoryItem = {
      message: {
        role: "thinking",
        content: "まず状況を整理しよう",
      },
      contextItems: [],
    };

    const { lastFrame } = render(
      <MemoizedMessage item={historyItem} index={1} />,
    );

    const output = lastFrame();
    expect(output).toContain("まず状況を整理しよう");
    expect(output).toContain("✦");
  });
});
