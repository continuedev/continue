import {
  acquireLocalRequestSlot,
  resetLocalRequestGates,
} from "core/llm/localRequestGate.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseSideQuestion,
  SIDE_QUESTION_INSTRUCTION,
  streamSideQuestion,
} from "./sideQuestion.js";

describe("parseSideQuestion", () => {
  it("reads /btw and the question from typed text", () => {
    expect(parseSideQuestion("/btw what did we change?")).toEqual({
      kind: "question",
      question: "what did we change?",
    });
  });

  it("treats /btw with no question as empty", () => {
    expect(parseSideQuestion("/btw")).toEqual({ kind: "empty" });
    expect(parseSideQuestion("/btw   ")).toEqual({ kind: "empty" });
  });

  it("leaves ordinary messages alone", () => {
    expect(parseSideQuestion("please fix /btw in the docs")).toEqual({
      kind: "none",
    });
    expect(parseSideQuestion("/init")).toEqual({ kind: "none" });
  });
});

describe("streamSideQuestion", () => {
  it("streams with tools off and appends the side-question instruction", async () => {
    const requests: Array<{ messages: unknown[]; tools?: unknown }> = [];
    const llmApi = {
      chatCompletionStream: vi.fn(async function* (body: {
        messages: unknown[];
        tools?: unknown;
      }) {
        requests.push({
          messages: JSON.parse(JSON.stringify(body.messages)),
          tools: body.tools,
        });
        yield {
          choices: [{ delta: { content: "A side answer." } }],
        };
      }),
    };

    const historyBefore = [
      {
        message: { role: "user" as const, content: "Read the file" },
        contextItems: [],
      },
      {
        message: { role: "assistant" as const, content: "Done." },
        contextItems: [],
      },
    ];
    const history = historyBefore.map((item) => ({ ...item }));

    const answer = await streamSideQuestion({
      question: "what did we do?",
      chatHistory: history,
      model: {
        provider: "openai",
        name: "test-model",
        model: "test-model",
      } as never,
      llmApi: llmApi as never,
      abortSignal: new AbortController().signal,
      systemMessage: "You are a helper.",
    });

    expect(answer).toBe("A side answer.");
    expect(history).toEqual(historyBefore);
    expect(requests).toHaveLength(1);
    expect(requests[0].tools).toBeUndefined();
    const last = requests[0].messages.at(-1) as {
      role: string;
      content: string;
    };
    expect(last.role).toBe("user");
    expect(last.content).toContain("what did we do?");
    expect(last.content).toContain(SIDE_QUESTION_INSTRUCTION);
    expect(last.content).toContain("Do not call tools");
  });

  it("waits for the local request gate before calling a local server", async () => {
    resetLocalRequestGates();
    const localBase = "http://127.0.0.1:8080/v1";
    const releaseHeld = await acquireLocalRequestSlot(localBase);
    let started = false;
    const llmApi = {
      chatCompletionStream: vi.fn(async function* () {
        started = true;
        yield {
          choices: [{ delta: { content: "After the turn." } }],
        };
      }),
    };

    const pending = streamSideQuestion({
      question: "what now?",
      chatHistory: [
        {
          message: { role: "user" as const, content: "Hi" },
          contextItems: [],
        },
      ],
      model: {
        provider: "openai",
        name: "local",
        model: "local",
        apiBase: localBase,
      } as never,
      llmApi: llmApi as never,
      abortSignal: new AbortController().signal,
      systemMessage: "You are a helper.",
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(started).toBe(false);
    expect(llmApi.chatCompletionStream).not.toHaveBeenCalled();

    releaseHeld();
    await expect(pending).resolves.toBe("After the turn.");
    expect(started).toBe(true);
  });
});

afterEach(() => {
  resetLocalRequestGates();
});
