import { describe, expect, it, vi } from "vitest";

import { OpenAIApi } from "../apis/OpenAI.js";

describe("OpenAI adapter usage on non-final chunks", () => {
  it("streams content and tool calls when every chunk also has usage", async () => {
    const openai = new OpenAIApi({
      provider: "openai",
      apiKey: "test",
      apiBase: "https://generativelanguage.googleapis.com/v1beta/openai/",
    });

    vi.spyOn(openai.openai.chat.completions, "create").mockResolvedValue(
      (async function* () {
        yield {
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "gemini-2.5-flash",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Hello " },
              finish_reason: null,
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        };
        yield {
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "gemini-2.5-flash",
          choices: [
            {
              index: 0,
              delta: {
                content: "world",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "read_file", arguments: '{"path":"a"}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        };
        yield {
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "gemini-2.5-flash",
          choices: [],
          usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        };
      })() as any,
    );

    const out = [];
    for await (const item of openai.chatCompletionStream(
      {
        model: "gemini-2.5-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
      new AbortController().signal,
    )) {
      out.push(item);
    }

    expect(
      out.map((item) => item.choices?.[0]?.delta?.content ?? "").join(""),
    ).toBe("Hello world");
    expect(
      out.flatMap((item) => item.choices?.[0]?.delta?.tool_calls ?? []),
    ).toEqual([
      {
        index: 0,
        id: "call_1",
        type: "function",
        function: { name: "read_file", arguments: '{"path":"a"}' },
      },
    ]);
    expect(out[out.length - 1]?.choices).toEqual([]);
    expect(out[out.length - 1]?.usage).toMatchObject({
      prompt_tokens: 8,
      completion_tokens: 4,
      total_tokens: 12,
    });
  });
});
