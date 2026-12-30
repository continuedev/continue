// File name: sessionSelection.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { Session } from "core/index.js";
import { expect, test, vi } from "vitest";

vi.mock("../session.js", () => ({
  loadSessionById: vi.fn(),
  loadOrCreateSessionById: vi.fn(),
}));

vi.mock("../services/index.js", () => ({
  services: {
    chatHistory: {
      initialize: vi.fn().mockResolvedValue({}),
    },
  },
}));

const { loadAndSetSession } = await import("./sessionSelection.js");
const { loadSessionById, loadOrCreateSessionById } =
  await import("../session.js");
const { services } = await import("../services/index.js");

test("loadAndSetSession activates the selected session before updating history", async () => {
  const session = {
    sessionId: "selected-session",
    title: "Selected session",
    workspaceDirectory: "/workspace",
    history: [],
  } as Session;
  vi.mocked(loadSessionById).mockReturnValue(session);
  vi.mocked(loadOrCreateSessionById).mockReturnValue(session);

  const closeCurrentScreen = vi.fn();
  const setChatHistory = vi.fn();
  const setShowIntroMessage = vi.fn();
  const onSessionLoaded = vi.fn();

  await loadAndSetSession(
    "selected-session",
    closeCurrentScreen,
    setChatHistory,
    setShowIntroMessage,
    onSessionLoaded,
  );

  expect(loadOrCreateSessionById).toHaveBeenCalledWith(
    "selected-session",
    session.history,
  );
  expect(services.chatHistory.initialize).toHaveBeenCalledWith(session, false);
  expect(onSessionLoaded).toHaveBeenCalledWith(session);
  expect(setChatHistory).toHaveBeenCalledWith(session.history);
  expect(closeCurrentScreen).toHaveBeenCalledOnce();
  expect(setShowIntroMessage).toHaveBeenCalledWith(false);
});
