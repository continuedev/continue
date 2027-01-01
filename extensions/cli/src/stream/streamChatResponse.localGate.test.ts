import {
  acquireLocalRequestSlot,
  resetLocalRequestGates,
} from "core/llm/localRequestGate.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { streamSideQuestion } from "../sideQuestion.js";

import { processStreamingResponse } from "./streamChatResponse.js";

const LOCAL = "http://127.0.0.1:8080/v1";

describe("CLI local request gate", () => {
  afterEach(() => {
    resetLocalRequestGates();
  });

  it("holds the slot for a local turn so /btw waits", async () => {
    resetLocalRequestGates();
    let releaseTurn!: () => void;
    const turnHeld = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    let turnStarted!: () => void;
    const turnStartedPromise = new Promise<void>((resolve) => {
      turnStarted = resolve;
    });

    const turnApi = {
      chatCompletionStream: vi.fn(async function* () {
        turnStarted();
        await turnHeld;
        yield { choices: [{ delta: { content: "turn done" } }] };
      }),
    };
    const sideApi = {
      chatCompletionStream: vi.fn(async function* () {
        yield { choices: [{ delta: { content: "side done" } }] };
      }),
    };

    const model = {
      provider: "openai",
      name: "local",
      model: "local",
      apiBase: LOCAL,
    } as never;

    const turn = processStreamingResponse({
      chatHistory: [
        {
          message: { role: "user", content: "hello" },
          contextItems: [],
        },
      ],
      model,
      llmApi: turnApi as never,
      abortController: new AbortController(),
      systemMessage: "You are a helper.",
    });

    await turnStartedPromise;

    const side = streamSideQuestion({
      question: "what happened?",
      chatHistory: [
        {
          message: { role: "user", content: "hello" },
          contextItems: [],
        },
      ],
      model,
      llmApi: sideApi as never,
      abortSignal: new AbortController().signal,
      systemMessage: "You are a helper.",
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(sideApi.chatCompletionStream).not.toHaveBeenCalled();

    releaseTurn();
    await turn;
    await expect(side).resolves.toBe("side done");
    expect(sideApi.chatCompletionStream).toHaveBeenCalledTimes(1);
  });

  it("does not keep the slot while a waiter could run between requests", async () => {
    const release = await acquireLocalRequestSlot(LOCAL);
    release();
    const next = await acquireLocalRequestSlot(LOCAL);
    next();
  });
});
