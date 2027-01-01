import { beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_SIDE_QUESTION } from "../sideQuestion.js";

import { createCliBackend } from "./backend.js";
import type { AcpSideNotice, AcpTurnCallbacks } from "./sideNotice.js";

const svc = vi.hoisted(() => ({
  history: [] as Array<{
    message: { role: string; content: string };
    contextItems: unknown[];
  }>,
  added: [] as string[],
  llmApi: null as unknown,
  model: {
    provider: "openai",
    name: "test-model",
    model: "test-model",
  },
}));

vi.mock("../services/index.js", () => ({
  SERVICE_NAMES: { CONFIG: "config", MODEL: "model" },
  getService: vi.fn(),
  initializeServices: vi.fn(),
  services: {
    model: {
      getState: () => ({ llmApi: svc.llmApi, model: svc.model }),
    },
    chatHistory: {
      getHistory: () => svc.history,
      addUserMessage: (text: string) => {
        svc.added.push(text);
        svc.history = [
          ...svc.history,
          { message: { role: "user", content: text }, contextItems: [] },
        ];
      },
    },
    toolPermissions: {
      getState: () => ({ currentMode: "normal" }),
    },
    systemMessage: {
      getSystemMessage: vi.fn(() => Promise.resolve("System message")),
      turnTail: vi.fn(() => undefined),
    },
  },
}));

vi.mock("../session.js", () => ({
  createSession: vi.fn(),
  isSessionInWorkspace: vi.fn(),
  listSavedSessions: vi.fn(),
  openSavedSession: vi.fn(),
  sessionExists: vi.fn(),
  getSessionLoop: vi.fn(() => undefined),
}));

vi.mock("../flags/flagProcessor.js", () => ({
  processCommandFlags: () => ({ permissionOverrides: {} }),
}));

vi.mock("../hooks/lifecycleHooks.js", () => ({
  runTurnWithStopHooks: vi.fn(),
}));

vi.mock("../hooks/promptHook.js", () => ({
  runUserPromptSubmitHooks: vi.fn(),
  describePromptBlocked: (reason: string) => reason,
}));

vi.mock("../permissions/permissionManager.js", () => ({
  toolPermissionManager: {
    approveRequest: vi.fn(),
    rejectRequest: vi.fn(),
  },
}));

vi.mock("../stream/streamChatResponse.js", () => ({
  streamChatResponse: vi.fn(),
}));

vi.mock("../systemMessage.js", () => ({
  constructSystemMessage: vi.fn(),
}));

vi.mock("./promptTurn.js", () => ({
  runAcpPromptTurn: vi.fn(),
}));

function callbacks() {
  const notices: AcpSideNotice[] = [];
  const content: string[] = [];
  const status: string[] = [];
  const cb: AcpTurnCallbacks = {
    onSideNotice: (notice) => notices.push(notice),
    onContent: (text) => content.push(text),
    onStatusMessage: (text) => status.push(text),
  };
  return { cb, notices, content, status };
}

describe("ACP backend /btw", () => {
  beforeEach(() => {
    svc.history = [
      {
        message: { role: "user", content: "Read the file" },
        contextItems: [],
      },
    ];
    svc.added = [];
    svc.llmApi = {
      chatCompletionStream: vi.fn(async function* () {
        yield { choices: [{ delta: { content: "A side answer." } }] };
      }),
    };
  });

  it("shows a /btw answer as a side notice and does not write history", async () => {
    const { runAcpPromptTurn } = await import("./promptTurn.js");
    const { streamChatResponse } =
      await import("../stream/streamChatResponse.js");
    const backend = createCliBackend({});
    const { cb, notices, content } = callbacks();
    const before = svc.history.map((item) => ({ ...item }));

    await backend.runTurn(
      "s1",
      "/btw what did we do?",
      cb,
      new AbortController().signal,
    );

    expect(notices).toEqual([
      {
        title: "/btw what did we do?",
        description: "A side answer.",
        severity: "info",
      },
    ]);
    expect(content).toEqual([]);
    expect(svc.history).toEqual(before);
    expect(svc.added).toEqual([]);
    expect(runAcpPromptTurn).not.toHaveBeenCalled();
    expect(streamChatResponse).not.toHaveBeenCalled();
  });

  it("asks for a question when /btw is empty", async () => {
    const backend = createCliBackend({});
    const { cb, notices, content } = callbacks();

    await backend.runTurn("s1", "/btw", cb, new AbortController().signal);

    expect(notices).toEqual([
      {
        title: "/btw",
        description: EMPTY_SIDE_QUESTION,
        severity: "error",
      },
    ]);
    expect(content).toEqual([]);
    expect(svc.added).toEqual([]);
  });

  it("puts a /btw error on the notice and does not write history", async () => {
    svc.llmApi = {
      chatCompletionStream: vi.fn(async function* () {
        throw new Error("model unavailable");
      }),
    };
    const backend = createCliBackend({});
    const { cb, notices, content } = callbacks();
    const before = svc.history.map((item) => ({ ...item }));

    await backend.runTurn(
      "s1",
      "/btw what failed?",
      cb,
      new AbortController().signal,
    );

    expect(notices).toEqual([
      {
        title: "/btw what failed?",
        description: "model unavailable",
        severity: "error",
      },
    ]);
    expect(content).toEqual([]);
    expect(svc.history).toEqual(before);
    expect(svc.added).toEqual([]);
  });
});
