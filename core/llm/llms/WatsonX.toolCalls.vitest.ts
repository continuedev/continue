import { describe, expect, test, vi } from "vitest";

const chunks = vi.hoisted(() => ({ list: [] as any[] }));
vi.mock("@continuedev/fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@continuedev/fetch")>()),
  streamSse: async function* () {
    for (const c of chunks.list) yield c;
  },
}));

import { ChatMessage } from "../../index.js";
import WatsonX from "./WatsonX.js";

async function run(): Promise<ChatMessage[]> {
  const w: any = Object.create(WatsonX.prototype);
  w.updateWatsonxToken = async () => {};
  w._getEndpoint = () => "http://watsonx.test/chat";
  w._getHeaders = () => ({});
  w.fetch = async () => ({});
  const out: ChatMessage[] = [];
  for await (const m of w._streamChat(
    [{ role: "user", content: "hi" }],
    new AbortController().signal,
    { model: "m" },
  )) {
    out.push(m);
  }
  return out;
}

const toolCalls = (out: ChatMessage[]) =>
  out.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : []));

// OpenAI chat-completion chunk shape, as WatsonX streams it
const fragment = (
  args: string,
  extra: object = {},
  finish: string | null = null,
) => ({
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, type: "function", function: { arguments: args } },
        ],
      },
      finish_reason: finish,
      ...extra,
    },
  ],
});

describe("WatsonX tool calls", () => {
  test("argument fragments of a call that never got a name are not forwarded as a call", async () => {
    chunks.list = [fragment('{"path":'), fragment('"a.ts"}', {}, "tool_calls")];
    const calls = toolCalls(await run());
    expect(calls.filter((c) => !c.function?.name)).toEqual([]);
  });

  test("a named call is still emitted whole at the finish", async () => {
    chunks.list = [
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "read_file", arguments: "" },
                },
              ],
            },
            finish_reason: "stop",
          },
        ],
      },
      fragment('{"path":"a.ts"}', {}, "tool_calls"),
    ];
    const calls = toolCalls(await run());
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      id: "call_1",
      function: { name: "read_file", arguments: '{"path":"a.ts"}' },
    });
  });
});
