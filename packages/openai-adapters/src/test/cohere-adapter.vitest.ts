import { fetchwithRequestOptions } from "@continuedev/fetch";
import type { ChatCompletionMessageParam } from "openai/resources/index.js";
import { expect, test, vi } from "vitest";
import { CohereApi } from "../apis/Cohere.js";

vi.mock("@continuedev/fetch", () => ({ fetchwithRequestOptions: vi.fn() }));

test.each([false, true])(
  "Cohere keeps the prompt and history on retry (stream: %s)",
  async (stream) => {
    const fetch = vi.mocked(fetchwithRequestOptions).mockReset();
    fetch.mockRejectedValue(new Error("offline"));
    const api = new CohereApi({ provider: "cohere" });
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: "Be brief" },
      { role: "user", content: "First" },
      { role: "assistant", content: "One" },
      { role: "user", content: "Second" },
    ];
    const body = { model: "command-r", messages };
    const signal = new AbortController().signal;
    const send = () =>
      stream
        ? api.chatCompletionStream({ ...body, stream: true }, signal).next()
        : api.chatCompletionNonStream(body, signal);

    await expect(send()).rejects.toThrow("offline");
    await expect(send()).rejects.toThrow("offline");

    const payloads = fetch.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)),
    );
    expect(payloads[0]).toMatchObject({
      preamble: "Be brief",
      chat_history: [
        { role: "USER", message: "First" },
        { role: "CHATBOT", message: "One" },
      ],
      message: "Second",
    });
    expect(payloads[1]).toEqual(payloads[0]);
    expect(messages).toHaveLength(4);
  },
);
