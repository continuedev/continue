import { describe, expect, it } from "vitest";

import OpenAI from "./OpenAI.js";

function chunk(extra: object) {
  return { id: "c1", object: "chat.completion.chunk", choices: [], ...extra };
}

async function lastUsage(chunks: object[], stream = true) {
  const llm = new OpenAI({
    model: "some-model",
    apiKey: "k",
    apiBase: "https://example.invalid/v1/",
  });
  (llm as any).openaiAdapter = {
    chatCompletionStream: async function* () {
      for (const c of chunks) yield c;
    },
    chatCompletionNonStream: async () => chunks[0],
  };
  let usage: any;
  for await (const m of llm.streamChat(
    [{ role: "user", content: "hi" }],
    new AbortController().signal,
    { model: "some-model", stream },
  )) {
    if (m.role === "assistant" && (m as any).usage) usage = (m as any).usage;
  }
  return usage;
}

describe("the finish reason of an OpenAI-format reply", () => {
  it("is kept on the usage, so an empty reply can say why it stopped", async () => {
    const usage = await lastUsage([
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      chunk({ usage: { prompt_tokens: 10, completion_tokens: 5 } }),
    ]);
    expect(usage.response?.stopReason).toBe("stop");
    expect(usage.promptTokens).toBe(10);
  });

  it("keeps `length` so the output-limit message is used", async () => {
    const usage = await lastUsage([
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: "length" }] }),
      chunk({ usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    ]);
    expect(usage.response?.stopReason).toBe("length");
  });

  it("takes the reason from the chunk that carries the usage (the Gemini adapter's last chunk)", async () => {
    const usage = await lastUsage([
      chunk({
        choices: [
          { index: 0, delta: { content: "par" }, finish_reason: "stop" },
        ],
      }),
      chunk({
        choices: [{ index: 0, delta: {}, finish_reason: "length" }],
        usage: { prompt_tokens: 7, completion_tokens: 2 },
      }),
    ]);
    expect(usage.response?.stopReason).toBe("length");
    expect(usage.promptTokens).toBe(7);
  });

  it("rejects a reply that sent content and no finish reason", async () => {
    await expect(
      lastUsage([
        chunk({ choices: [{ index: 0, delta: { content: "hi" } }] }),
        chunk({ usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      ]),
    ).rejects.toThrow(/ended before the response was complete/);
  });

  it("accepts a finish reason even when [DONE] never arrives", async () => {
    const usage = await lastUsage([
      chunk({
        choices: [
          { index: 0, delta: { content: "hi" }, finish_reason: "stop" },
        ],
      }),
      chunk({ usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    ]);
    expect(usage.response?.stopReason).toBe("stop");
  });

  it("is kept for a reply that is not streamed", async () => {
    const usage = await lastUsage(
      [
        {
          id: "r1",
          choices: [
            {
              index: 0,
              finish_reason: "content_filter",
              message: { role: "assistant", content: "" },
            },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 0 },
        },
      ],
      false,
    );
    expect(usage.response?.stopReason).toBe("content_filter");
  });
});

describe("an adapter's account of a stop", () => {
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  const choices = [{ index: 0, delta: {}, finish_reason: "content_filter" }];

  it("is kept on the usage, streamed or not", async () => {
    const streamed = await lastUsage([
      chunk({ choices, usage, stopDetail: "why" }),
    ]);
    expect(streamed.response?.stopDetail).toBe("why");

    const whole = await lastUsage(
      [
        {
          id: "r1",
          choices: [
            {
              index: 0,
              finish_reason: "content_filter",
              message: { role: "assistant", content: "" },
            },
          ],
          usage,
          stopDetail: "why",
        },
      ],
      false,
    );
    expect(whole.response?.stopDetail).toBe("why");
  });
});

describe("an adapter's account of a stop that came with no token counts", () => {
  async function messages(reply: object, stream: boolean) {
    const llm = new OpenAI({
      model: "some-model",
      apiKey: "k",
      apiBase: "https://example.invalid/v1/",
    });
    (llm as any).openaiAdapter = {
      chatCompletionStream: async function* () {
        yield reply;
      },
      chatCompletionNonStream: async () => reply,
    };
    const out: any[] = [];
    for await (const m of llm.streamChat(
      [{ role: "user", content: "hi" }],
      new AbortController().signal,
      { model: "some-model", stream },
    )) {
      out.push(m);
    }
    return out;
  }

  const blocked = { id: "r1", stopDetail: "why" };

  it.each([
    [
      "streamed",
      true,
      chunk({
        choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }],
        ...blocked,
      }),
    ],
    [
      "not streamed",
      false,
      {
        ...blocked,
        choices: [
          {
            index: 0,
            finish_reason: "content_filter",
            message: { role: "assistant", content: "" },
          },
        ],
      },
    ],
  ])("is kept, and no counts are made up (%s)", async (_, stream, reply) => {
    const out = await messages(reply, stream);
    expect(out.map((m) => m.response).filter(Boolean)).toEqual([
      { stopReason: "content_filter", stopDetail: "why" },
    ]);
    expect(out.filter((m) => m.usage)).toEqual([]);
  });
});
