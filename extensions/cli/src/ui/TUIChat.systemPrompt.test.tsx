// File name: TUIChat.systemPrompt.test.tsx
// © 2026 Schwarzemona All rights reserved.
import type { ChatHistoryItem, Session } from "core/index.js";
import { render } from "ink-testing-library";
import React from "react";
import { expect, test } from "vitest";

import { AppRoot } from "./AppRoot.js";

test("TUIChat hides the initial system prompt in serve mode", () => {
  const systemPrompt = "SYSTEM_PROMPT_SHOULD_NOT_BE_DISPLAYED";
  const history = [
    {
      message: { role: "system", content: systemPrompt },
      contextItems: [],
    },
    {
      message: { role: "user", content: "visible-user-message" },
      contextItems: [],
    },
  ] as ChatHistoryItem[];
  const session = {
    sessionId: "serve-system-prompt-session",
    title: "Serve prompt test",
    workspaceDirectory: "/workspace",
    history,
  } as Session;

  const { lastFrame } = render(
    React.createElement(AppRoot, {
      initialSession: session,
      isServeMode: true,
    }),
  );

  expect(lastFrame()).not.toContain(systemPrompt);
  expect(lastFrame()).toContain("visible-user-message");
  expect(session.history[0].message.content).toBe(systemPrompt);
});
