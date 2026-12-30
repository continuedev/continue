// File name: TUIChat.scroll.test.tsx
// © 2026 Schwarzemona All rights reserved.
import type { ChatHistoryItem, Session } from "core/index.js";
import { render } from "ink-testing-library";
import React from "react";
import { expect, test } from "vitest";

import { AppRoot } from "./AppRoot.js";

test("TUIChat keeps the latest pending message visible with a long history", () => {
  const history = Array.from({ length: 40 }, (_, index) => ({
    message: {
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `message-${index}`,
    },
    contextItems: [],
  })) as ChatHistoryItem[];
  const session = {
    sessionId: "scroll-session",
    title: "Scroll session",
    workspaceDirectory: "/workspace",
    history,
  } as Session;

  const { lastFrame } = render(
    React.createElement(AppRoot, {
      initialSession: session,
      isServeMode: true,
    }),
  );

  expect(lastFrame()).toContain("message-39");
});
