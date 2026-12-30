// File name: serve.tui.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { Session } from "core/index.js";
import { expect, test, vi } from "vitest";

vi.mock("../ui/index.js", () => ({
  startTUIChat: vi.fn(),
}));

vi.mock("../util/cli.js", () => ({
  isTTYless: vi.fn(),
}));

const { startServeTui } = await import("./serve.tui.js");
const { startTUIChat } = await import("../ui/index.js");
const { isTTYless } = await import("../util/cli.js");

const session = {
  sessionId: "serve-session",
  title: "Serve session",
  workspaceDirectory: "/workspace",
  history: [],
} as Session;

test("startServeTui passes the existing session and serve stream callbacks", async () => {
  const unmount = vi.fn();
  vi.mocked(isTTYless).mockReturnValue(false);
  vi.mocked(startTUIChat).mockResolvedValue({ unmount });
  const onStreamStart = vi.fn();
  const onStreamEnd = vi.fn();

  const result = await startServeTui({
    session,
    onStreamStart,
    onStreamEnd,
  });

  expect(startTUIChat).toHaveBeenCalledWith({
    skipOnboarding: true,
    initialSession: session,
    isServeMode: true,
    manageSigint: false,
    onStreamStart,
    onStreamEnd,
  });
  expect(result).toBe(unmount);
});

test("startServeTui keeps server-only mode when no TTY is available", async () => {
  vi.mocked(isTTYless).mockReturnValue(true);
  vi.mocked(startTUIChat).mockClear();

  const result = await startServeTui({
    session,
    onStreamStart: vi.fn(),
    onStreamEnd: vi.fn(),
  });

  expect(result).toBeNull();
  expect(startTUIChat).not.toHaveBeenCalled();
});
