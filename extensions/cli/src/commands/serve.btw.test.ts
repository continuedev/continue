import type { AddressInfo } from "net";

import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { messageQueue } from "../stream/messageQueue.js";

import type { ServerState } from "./serve.helpers.js";
import { registerMessageRoutes } from "./serve.messages.js";

const svc = vi.hoisted(() => ({
  history: [] as Array<{
    message: { role: string; content: string };
    contextItems: unknown[];
  }>,
}));

vi.mock("../services/index.js", () => ({
  services: {
    systemMessage: {
      getSystemMessage: vi.fn(() => Promise.resolve("System message")),
      turnTail: vi.fn(() => undefined),
    },
    toolPermissions: {
      getState: vi.fn(() => ({ currentMode: "normal" })),
      isHeadless: vi.fn(() => true),
    },
    chatHistory: {
      isReady: () => true,
      getHistory: () => svc.history,
      setHistory: (h: typeof svc.history) => {
        svc.history = h;
      },
      addUserMessage: (content: string) => {
        svc.history = [
          ...svc.history,
          { message: { role: "user", content }, contextItems: [] },
        ];
      },
      addAssistantMessage: (content: string) => {
        svc.history = [
          ...svc.history,
          { message: { role: "assistant", content }, contextItems: [] },
        ];
      },
    },
  },
}));

vi.mock("../session.js", () => ({
  updateSessionHistory: vi.fn(),
  trackSessionUsage: vi.fn(),
  getSessionLoop: vi.fn(() => undefined),
  getCompleteStateSnapshot: (
    session: unknown,
    isProcessing: boolean,
    messageQueueLength: number,
    pendingPermission: unknown,
  ) => ({ session, isProcessing, messageQueueLength, pendingPermission }),
}));

vi.mock("../hooks/promptHook.js", () => ({
  runUserPromptSubmitHooks: vi.fn(async (prompt: string) => ({ prompt })),
  describePromptBlocked: (reason: string) => `Blocked: ${reason}`,
}));

vi.mock("../util/exit.js", () => ({
  gracefulExit: vi.fn(),
}));

describe("cn serve: /btw side question", () => {
  let server: ReturnType<express.Application["listen"]> | null = null;
  let baseUrl = "";
  let state: ServerState;

  async function start(llmApi: unknown) {
    state = {
      session: { history: svc.history } as never,
      config: {},
      model: {
        provider: "openai",
        name: "gpt-4",
        model: "gpt-4",
        defaultCompletionOptions: { contextLength: 8192, maxTokens: 2048 },
      },
      isProcessing: false,
      lastActivity: Date.now(),
      currentAbortController: null,
      serverRunning: true,
      pendingPermission: null,
    };
    const app = express();
    app.use(express.json());
    registerMessageRoutes(app, {
      state,
      llmApi,
      syncSessionHistory: () => {},
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  beforeEach(() => {
    svc.history = [
      { message: { role: "user", content: "Read the file" }, contextItems: [] },
      { message: { role: "assistant", content: "Done." }, contextItems: [] },
    ];
    messageQueue.clear();
    messageQueue.resume();
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it("answers POST /btw without writing history or marking the session busy", async () => {
    let sent:
      { tools?: unknown; messages: Array<{ content?: string }> } | undefined;
    const llmApi = {
      chatCompletionStream: vi.fn(async function* (body: {
        tools?: unknown;
        messages: Array<{ content?: string }>;
      }) {
        sent = body;
        yield { choices: [{ delta: { content: "A side answer." } }] };
      }),
    };
    await start(llmApi);
    const historyBefore = svc.history.map((item) => ({ ...item }));

    const res = await fetch(`${baseUrl}/btw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "what did we do?" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.sideQuestion).toBe(true);
    expect(body.answer).toBe("A side answer.");
    expect(svc.history).toEqual(historyBefore);
    expect(state.isProcessing).toBe(false);
    expect(messageQueue.getQueueLength()).toBe(0);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
    expect(sent?.tools).toBeUndefined();
    expect(String(sent?.messages.at(-1)?.content)).toContain("what did we do?");
  });

  it("does not treat POST /message /btw as a normal turn", async () => {
    const llmApi = {
      chatCompletionStream: vi.fn(async function* () {
        yield { choices: [{ delta: { content: "Still a side answer." } }] };
      }),
    };
    await start(llmApi);

    const res = await fetch(`${baseUrl}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "/btw what did we do?" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.queued).toBeUndefined();
    expect(body.answer).toBe("Still a side answer.");
    expect(
      svc.history.some((item) => String(item.message.content).includes("/btw")),
    ).toBe(false);
    expect(state.isProcessing).toBe(false);
  });
});
