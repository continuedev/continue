import { describe, expect, it, vi } from "vitest";

import { EMPTY_SIDE_QUESTION } from "../sideQuestion.js";

vi.mock("../services/index.js", () => ({
  services: {
    systemMessage: {
      getSystemMessage: vi.fn(() => Promise.resolve("System message")),
      turnTail: vi.fn(() => undefined),
    },
    toolPermissions: {
      getState: vi.fn(() => ({ currentMode: "normal" })),
    },
  },
}));

import {
  clientAdvertisesNotices,
  formatMarkedSideNotice,
  runAcpSideQuestion,
  sideNoticeFromAnswer,
  sideNoticeUpdate,
} from "./sideNotice.js";

const model = {
  provider: "openai",
  name: "test-model",
  model: "test-model",
} as never;

function history() {
  return [
    {
      message: { role: "user" as const, content: "Read the file" },
      contextItems: [],
    },
    {
      message: { role: "assistant" as const, content: "Done." },
      contextItems: [],
    },
  ];
}

describe("clientAdvertisesNotices", () => {
  it("is true only when session.notices is an object", () => {
    expect(clientAdvertisesNotices({ session: { notices: {} } })).toBe(true);
    expect(clientAdvertisesNotices({ session: { notices: null } })).toBe(false);
    expect(clientAdvertisesNotices({ session: {} })).toBe(false);
    expect(clientAdvertisesNotices({ session: null })).toBe(false);
    expect(clientAdvertisesNotices({})).toBe(false);
    expect(clientAdvertisesNotices(undefined)).toBe(false);
  });
});

describe("sideNoticeUpdate", () => {
  const notice = sideNoticeFromAnswer({
    question: "what did we change?",
    answer: "The parser.",
  });

  it("sends an ACP notice when the client advertised notices", () => {
    expect(sideNoticeUpdate(notice, true)).toEqual({
      sessionUpdate: "notice",
      severity: "info",
      title: "/btw what did we change?",
      description: "The parser.",
    });
  });

  it("sends a marked chunk when the client has no notice channel", () => {
    expect(sideNoticeUpdate(notice, false)).toEqual({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: "/btw what did we change?\nThe parser.",
      },
    });
    expect(formatMarkedSideNotice(notice)).toBe(
      "/btw what did we change?\nThe parser.",
    );
  });
});

describe("runAcpSideQuestion", () => {
  it("answers /btw on the notice channel and leaves history unchanged", async () => {
    const chatHistory = history();
    const before = chatHistory.map((item) => ({ ...item }));
    const notices: unknown[] = [];
    const llmApi = {
      chatCompletionStream: vi.fn(async function* () {
        yield { choices: [{ delta: { content: "A side answer." } }] };
      }),
    };

    const handled = await runAcpSideQuestion({
      text: "/btw what did we do?",
      chatHistory,
      model,
      llmApi: llmApi as never,
      abortSignal: new AbortController().signal,
      show: (notice) => notices.push(notice),
    });

    expect(handled).toBe(true);
    expect(chatHistory).toEqual(before);
    expect(notices).toEqual([
      {
        title: "/btw what did we do?",
        description: "A side answer.",
        severity: "info",
      },
    ]);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
  });

  it("asks for a question when /btw is empty", async () => {
    const notices: unknown[] = [];
    const llmApi = { chatCompletionStream: vi.fn() };

    const handled = await runAcpSideQuestion({
      text: "/btw",
      chatHistory: history(),
      model,
      llmApi: llmApi as never,
      abortSignal: new AbortController().signal,
      show: (notice) => notices.push(notice),
    });

    expect(handled).toBe(true);
    expect(llmApi.chatCompletionStream).not.toHaveBeenCalled();
    expect(notices).toEqual([
      {
        title: "/btw",
        description: EMPTY_SIDE_QUESTION,
        severity: "error",
      },
    ]);
  });

  it("puts a stream error on the notice and does not throw", async () => {
    const chatHistory = history();
    const before = chatHistory.map((item) => ({ ...item }));
    const notices: unknown[] = [];
    const llmApi = {
      chatCompletionStream: vi.fn(async function* () {
        throw new Error("model unavailable");
      }),
    };

    await expect(
      runAcpSideQuestion({
        text: "/btw what failed?",
        chatHistory,
        model,
        llmApi: llmApi as never,
        abortSignal: new AbortController().signal,
        show: (notice) => notices.push(notice),
      }),
    ).resolves.toBe(true);

    expect(chatHistory).toEqual(before);
    expect(notices).toEqual([
      {
        title: "/btw what failed?",
        description: "model unavailable",
        severity: "error",
      },
    ]);
  });

  it("leaves ordinary prompts alone", async () => {
    const show = vi.fn();
    const handled = await runAcpSideQuestion({
      text: "please fix /btw in the docs",
      chatHistory: history(),
      model,
      llmApi: { chatCompletionStream: vi.fn() } as never,
      abortSignal: new AbortController().signal,
      show,
    });
    expect(handled).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
