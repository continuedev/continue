import { describe, expect, it, vi } from "vitest";

const send = vi.fn();

vi.mock("@aws-sdk/client-bedrock-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BedrockRuntimeClient: vi.fn().mockImplementation(function () {
    return { send, middlewareStack: { add: vi.fn() } };
  }),
  ConverseStreamCommand: vi.fn().mockImplementation(function (input: any) {
    return { input };
  }),
  ConverseCommand: vi.fn().mockImplementation(function (input: any) {
    return { input };
  }),
}));

import type { ChatMessage, ToolCallDelta } from "..";
import Bedrock from "../llm/llms/Bedrock";
import { fromChatCompletionChunk } from "../llm/openaiTypeConverters";

import {
  isPhantomToolCall,
  matchStreamedToolCall,
  type StreamedCallKey,
} from "./streamedToolCalls";

/**
 * A merge as the IDE's reducer and the CLI make it: the matcher picks the
 * call, names and arguments are appended. Enough to see which call each
 * delta of a real converter's output reaches.
 */
function assemble(deltas: ToolCallDelta[]) {
  const calls: (StreamedCallKey & { args: string })[] = [];
  for (const delta of deltas) {
    const { at } = matchStreamedToolCall(delta, calls);
    const name = delta.function?.name ?? "";
    const args = delta.function?.arguments ?? "";
    if (at < 0) {
      calls.push({ id: delta.id ?? "", index: delta.index, name, args });
      continue;
    }
    const call = calls[at];
    if (!call.id && delta.id) call.id = delta.id;
    if (call.index === undefined) call.index = delta.index;
    if (name && !call.name.startsWith(name)) {
      call.name = name.startsWith(call.name) ? name : call.name + name;
    }
    call.args += args;
  }
  return calls.map(({ id, name, args }) => ({ id, name, args }));
}

const deltasOf = (messages: ChatMessage[]) =>
  messages.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : []));

describe("matchStreamedToolCall", () => {
  const open: StreamedCallKey[] = [{ id: "A", name: "read_file" }];

  it("a fragment with an index nothing has is the call that had no index", () => {
    expect(
      matchStreamedToolCall(
        { index: 0, function: { arguments: "{" } } as any,
        open,
      ),
    ).toEqual({ at: 0, dropId: false });
  });

  it("a fragment with an unknown id and no name continues the open call, without its id", () => {
    expect(
      matchStreamedToolCall(
        { id: "B", function: { arguments: "{" } } as any,
        open,
      ),
    ).toEqual({ at: 0, dropId: true });
  });

  it("a new id with a name starts a call", () => {
    expect(
      matchStreamedToolCall({ id: "B", function: { name: "ls" } }, open),
    ).toEqual({ at: -1, dropId: false });
  });

  it("a new id at a new index starts a call even without a name", () => {
    expect(
      matchStreamedToolCall({ id: "B", index: 1 }, [
        { id: "A", index: 0, name: "ls" },
      ]),
    ).toEqual({ at: -1, dropId: false });
  });

  it("with no call open, anything starts one", () => {
    expect(matchStreamedToolCall({ index: 0 }, [])).toEqual({
      at: -1,
      dropId: false,
    });
  });
});

describe("isPhantomToolCall", () => {
  it("is a call with neither name nor arguments", () => {
    expect(isPhantomToolCall("", "")).toBe(true);
    expect(isPhantomToolCall("", " {} ")).toBe(true);
    expect(isPhantomToolCall("", '{"a":1}')).toBe(false);
    expect(isPhantomToolCall("ls", "")).toBe(false);
  });
});

const tools = ["read_file", "ls"].map((name) => ({
  type: "function" as const,
  displayTitle: name,
  wouldLikeTo: name,
  isCurrently: name,
  hasAlready: name,
  readonly: true,
  group: "t",
  function: {
    name,
    description: name,
    parameters: {
      type: "object",
      properties: { filepath: { type: "string" }, dirPath: { type: "string" } },
    },
  },
}));

async function bedrockMessages(model: string, events: unknown[]) {
  send.mockReset();
  send.mockResolvedValueOnce({
    $metadata: { requestId: "r1" },
    stream: (async function* () {
      yield* events;
    })(),
  });
  const llm = new Bedrock({
    apiKey: "k",
    model,
    region: "us-east-1",
    capabilities: { tools: true },
  } as any);
  const out: ChatMessage[] = [];
  for await (const m of llm.streamChat(
    [{ role: "user", content: "read a and list b" }],
    new AbortController().signal,
    { tools } as any,
  )) {
    out.push(m);
  }
  return out;
}

/** Reasoning, then two toolUse blocks, as Converse streams them. */
const TWO_CALLS = [
  {
    contentBlockDelta: {
      contentBlockIndex: 0,
      delta: { reasoningContent: { text: "two calls" } },
    },
  },
  {
    contentBlockDelta: {
      contentBlockIndex: 0,
      delta: { reasoningContent: { signature: "sig" } },
    },
  },
  { contentBlockStop: { contentBlockIndex: 0 } },
  {
    contentBlockStart: {
      contentBlockIndex: 1,
      start: { toolUse: { toolUseId: "t1", name: "read_file" } },
    },
  },
  {
    contentBlockDelta: {
      contentBlockIndex: 1,
      delta: { toolUse: { input: '{"filepath":' } },
    },
  },
  {
    contentBlockDelta: {
      contentBlockIndex: 1,
      delta: { toolUse: { input: '"a"}' } },
    },
  },
  { contentBlockStop: { contentBlockIndex: 1 } },
  {
    contentBlockStart: {
      contentBlockIndex: 2,
      start: { toolUse: { toolUseId: "t2", name: "ls" } },
    },
  },
  {
    contentBlockDelta: {
      contentBlockIndex: 2,
      delta: { toolUse: { input: '{"dirPath":"b"}' } },
    },
  },
  { contentBlockStop: { contentBlockIndex: 2 } },
  { messageStop: { stopReason: "tool_use" } },
];

describe("real converter output, merged by the shared matcher", () => {
  it.each([
    // streams tool input as it comes
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    // tool input held until its block ends (ToolInputGate)
    "qwen.qwen3-coder-30b-a3b-v1:0",
  ])(
    "Bedrock (%s): two calls keep their names and arguments",
    async (model) => {
      const deltas = deltasOf(await bedrockMessages(model, TWO_CALLS));
      // What core's converter sends: the start with id and name, fragments with
      // the start's id, and never an index
      expect(deltas.every((d) => d.index === undefined)).toBe(true);
      expect(deltas.every((d) => !!d.id)).toBe(true);
      expect(assemble(deltas)).toEqual([
        { id: "t1", name: "read_file", args: '{"filepath":"a"}' },
        { id: "t2", name: "ls", args: '{"dirPath":"b"}' },
      ]);
    },
  );

  it("an OpenAI-compatible server: interleaved parallel calls keep their names", () => {
    const chunk = (delta: object) =>
      fromChatCompletionChunk({
        id: "x",
        object: "chat.completion.chunk",
        created: 0,
        model: "m",
        choices: [{ index: 0, finish_reason: "stop", delta }],
      } as any);
    const messages = [
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "c0",
            type: "function",
            function: { name: "read_file", arguments: "" },
          },
        ],
      }),
      chunk({
        tool_calls: [
          {
            index: 1,
            id: "c1",
            type: "function",
            function: { name: "ls", arguments: "" },
          },
        ],
      }),
      chunk({ tool_calls: [{ index: 1, function: { arguments: "{}" } }] }),
      chunk({
        tool_calls: [{ index: 0, function: { arguments: '{"filepath":"a"}' } }],
      }),
      // A trailing delta some servers send: index only, nothing in it
      chunk({ tool_calls: [{ index: 2, function: { arguments: "" } }] }),
    ].flatMap((m) => (Array.isArray(m) ? m : m ? [m] : []));
    expect(assemble(deltasOf(messages))).toEqual([
      { id: "c0", name: "read_file", args: '{"filepath":"a"}' },
      { id: "c1", name: "ls", args: "{}" },
    ]);
  });
});
