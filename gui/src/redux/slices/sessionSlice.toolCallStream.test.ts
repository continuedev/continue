import type { ChatMessage, ToolCallDelta } from "core";
import { fromChatCompletionChunk } from "core/llm/openaiTypeConverters";
import { describe, expect, it } from "vitest";
import { findAllCurToolCalls } from "../util";
import {
  ChatHistoryItemWithMessageId,
  dropPhantomToolCalls,
  sessionSlice,
  streamUpdate,
} from "./sessionSlice";

/**
 * The streamed tool-call shapes that turned one call into two: the real one
 * without its arguments, and one with no name ("There is no tool named .").
 * The reducer here is the real one, with the real delta merge.
 */

type State = ReturnType<typeof sessionSlice.reducer>;

function start(): State {
  return {
    ...sessionSlice.getInitialState(),
    history: [
      {
        message: { role: "user", content: "go", id: "u1" },
        contextItems: [],
      },
    ] as ChatHistoryItemWithMessageId[],
    isStreaming: true,
  } as State;
}

const call = (delta: ToolCallDelta): ChatMessage => ({
  role: "assistant",
  content: "",
  toolCalls: [{ type: "function", ...delta }],
});

function stream(chunks: ChatMessage[][], state = start()): State {
  for (const chunk of chunks) {
    state = sessionSlice.reducer(state, streamUpdate(chunk));
  }
  return state;
}

/** The calls of the reply, as name and arguments. */
function calls(state: State) {
  return findAllCurToolCalls(state.history).map((s) => ({
    id: s.toolCallId,
    name: s.toolCall.function.name,
    args: s.toolCall.function.arguments,
  }));
}

describe("streamed tool calls that used to lose their name", () => {
  it("shape 1: a first delta with no index, then fragments with one", () => {
    const state = stream([
      [call({ id: "A", function: { name: "read_file", arguments: "" } })],
      [call({ index: 0, function: { arguments: '{"filepath":' } })],
      [call({ index: 0, function: { arguments: '"a.ts"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "A", name: "read_file", args: '{"filepath":"a.ts"}' },
    ]);
  });

  it("shape 2: a trailing delta with a new id and nothing else is dropped at the end", () => {
    let state = stream([
      [
        call({
          id: "A",
          index: 0,
          function: { name: "ls", arguments: '{"dirPath":"src"}' },
        }),
      ],
      [call({ id: "B", index: 1, function: { name: "", arguments: "" } })],
    ]);
    expect(calls(state)).toHaveLength(2);
    state = sessionSlice.reducer(state, dropPhantomToolCalls());
    expect(calls(state)).toEqual([
      { id: "A", name: "ls", args: '{"dirPath":"src"}' },
    ]);
    const message = state.history.at(-1)!.message;
    expect(message.role === "assistant" && message.toolCalls).toHaveLength(1);
  });

  it("shape 2: a reply whose only call is a phantom has no call left", () => {
    let state = stream([
      [call({ id: "B", index: 0, function: { name: "", arguments: "{}" } })],
    ]);
    state = sessionSlice.reducer(state, dropPhantomToolCalls());
    expect(calls(state)).toEqual([]);
    const message = state.history.at(-1)!.message;
    expect(message.role === "assistant" && message.toolCalls).toBeUndefined();
  });

  it("keeps a call with no name that carries arguments, so it is answered", () => {
    let state = stream([
      [call({ id: "B", index: 0, function: { arguments: '{"x":1}' } })],
    ]);
    state = sessionSlice.reducer(state, dropPhantomToolCalls());
    expect(calls(state)).toEqual([{ id: "B", name: "", args: '{"x":1}' }]);
  });

  it("shape 3: a first delta with an index and no id, the id on a later one", () => {
    const state = stream([
      [call({ index: 0, function: { name: "read_file", arguments: "" } })],
      [call({ index: 0, id: "A", function: { arguments: '{"filepath":' } })],
      [call({ index: 0, function: { arguments: '"a.ts"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "A", name: "read_file", args: '{"filepath":"a.ts"}' },
    ]);
  });

  it("shape 4: a new id on every delta of one call, with its index", () => {
    const state = stream([
      [
        call({
          id: "x1",
          index: 0,
          function: { name: "read_file", arguments: "" },
        }),
      ],
      [call({ id: "x2", index: 0, function: { arguments: '{"filepath":' } })],
      [call({ id: "x3", index: 0, function: { arguments: '"a.ts"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "x1", name: "read_file", args: '{"filepath":"a.ts"}' },
    ]);
  });

  it("shape 4: a new id on every delta of one call, without an index", () => {
    const state = stream([
      [call({ id: "x1", function: { name: "read_file", arguments: "" } })],
      [call({ id: "x2", function: { arguments: '{"filepath":' } })],
      [call({ id: "x3", function: { arguments: '"a.ts"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "x1", name: "read_file", args: '{"filepath":"a.ts"}' },
    ]);
  });

  it("reasoning in the middle of a call: the next fragments still reach it", () => {
    const state = stream([
      [
        call({
          id: "A",
          index: 0,
          function: { name: "read_file", arguments: '{"filepath":' },
        }),
      ],
      [
        { role: "thinking", content: "the file is in src" },
        call({ index: 0, function: { arguments: '"src/a.ts"}' } }),
      ],
    ]);
    expect(calls(state)).toEqual([
      { id: "A", name: "read_file", args: '{"filepath":"src/a.ts"}' },
    ]);
  });
});

describe("streamed tool calls that already merged, still merge", () => {
  it("parallel calls interleaved by index", () => {
    const state = stream([
      [call({ id: "a", index: 0, function: { name: "read_file" } })],
      [call({ id: "b", index: 1, function: { name: "ls" } })],
      [call({ index: 1, function: { arguments: '{"dirPath":"src"}' } })],
      [call({ index: 0, function: { arguments: '{"filepath":"a"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "a", name: "read_file", args: '{"filepath":"a"}' },
      { id: "b", name: "ls", args: '{"dirPath":"src"}' },
    ]);
  });

  it("ids only, every delta carrying the id and the name (core's Anthropic)", () => {
    const state = stream([
      [call({ id: "a", function: { name: "read_file", arguments: "" } })],
      [call({ id: "a", function: { name: "read_file", arguments: '{"f' } })],
      [call({ id: "b", function: { name: "ls", arguments: "" } })],
      [call({ id: "a", function: { name: "read_file", arguments: '":1}' } })],
      [call({ id: "b", function: { name: "ls", arguments: "{}" } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "a", name: "read_file", args: '{"f":1}' },
      { id: "b", name: "ls", args: "{}" },
    ]);
  });

  it("parallel calls that all say index 0 and differ by id (the Anthropic adapter)", () => {
    const state = stream([
      [call({ id: "a", index: 0, function: { name: "read_file" } })],
      [call({ id: "a", index: 0, function: { arguments: '{"f":1}' } })],
      [call({ id: "b", index: 0, function: { name: "ls" } })],
      [call({ id: "b", index: 0, function: { arguments: "{}" } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "a", name: "read_file", args: '{"f":1}' },
      { id: "b", name: "ls", args: "{}" },
    ]);
  });

  it("whole calls that all say index 0, two to the same tool (the Gemini adapter)", () => {
    const state = stream([
      [
        call({
          id: "g1",
          index: 0,
          function: { name: "read_file", arguments: '{"filepath":"a"}' },
        }),
      ],
      [
        call({
          id: "g2",
          index: 0,
          function: { name: "read_file", arguments: '{"filepath":"b"}' },
        }),
      ],
    ]);
    expect(calls(state)).toEqual([
      { id: "g1", name: "read_file", args: '{"filepath":"a"}' },
      { id: "g2", name: "read_file", args: '{"filepath":"b"}' },
    ]);
  });

  it("the name streamed in full each time, with neither id nor index", () => {
    const state = stream([
      [call({ function: { name: "read_fi" } })],
      [call({ function: { name: "read_file", arguments: "{}" } })],
    ]);
    expect(calls(state).map((c) => c.name)).toEqual(["read_file"]);
  });

  it("keeps one edit call of several in one chunk", () => {
    const state = stream([
      [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "e1",
              type: "function",
              function: { name: "edit_existing_file", arguments: "{}" },
            },
            {
              id: "e2",
              type: "function",
              function: { name: "edit_existing_file", arguments: "{}" },
            },
          ],
        },
      ],
    ]);
    expect(calls(state).map((c) => c.id)).toEqual(["e1"]);
  });
});

describe("provider stream shapes through the reducer", () => {
  // What core/llm/llms/Bedrock.ts yields for two toolUse blocks (pinned by
  // core/tools/streamedToolCalls.vitest.ts): the start with id and name and no
  // index, fragments with the id from the block's start, no index, no name
  it("Bedrock (core converter): two calls, fragments by id", () => {
    const state = stream([
      [call({ id: "t1", function: { name: "read_file", arguments: "" } })],
      [call({ id: "t1", function: { arguments: '{"filepath":"a"}' } })],
      [call({ id: "t2", function: { name: "ls", arguments: "" } })],
      [call({ id: "t2", function: { arguments: '{"dirPath":"b"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "t1", name: "read_file", args: '{"filepath":"a"}' },
      { id: "t2", name: "ls", args: '{"dirPath":"b"}' },
    ]);
  });

  it("Bedrock (core converter): the repaired fragment with neither id nor index", () => {
    const state = stream([
      [call({ id: "t1", function: { name: "read_file", arguments: "" } })],
      [call({ function: { name: undefined, arguments: '{"filepath":"a"}' } })],
    ]);
    expect(calls(state)).toEqual([
      { id: "t1", name: "read_file", args: '{"filepath":"a"}' },
    ]);
  });

  it("an OpenAI-compatible local server, through the real chunk converter", () => {
    // llama.cpp-style chunks: id, index and name first, then index only,
    // two calls in parallel, and reasoning before them
    const chunks = [
      { delta: { reasoning_content: "two files" } },
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "c0",
              type: "function",
              function: { name: "read_file", arguments: "" },
            },
          ],
        },
      },
      {
        delta: {
          tool_calls: [{ index: 0, function: { arguments: '{"filepath":' } }],
        },
      },
      {
        delta: {
          tool_calls: [
            {
              index: 1,
              id: "c1",
              type: "function",
              function: { name: "read_file", arguments: '{"filepath":"b"}' },
            },
          ],
        },
      },
      {
        delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] },
      },
    ].map((choice) => {
      const out = fromChatCompletionChunk({
        id: "x",
        object: "chat.completion.chunk",
        created: 0,
        model: "m",
        choices: [{ index: 0, finish_reason: "stop", ...choice }],
      } as any);
      return Array.isArray(out) ? out : out ? [out] : [];
    });
    const state = stream(chunks);
    expect(calls(state)).toEqual([
      { id: "c0", name: "read_file", args: '{"filepath":"a"}' },
      { id: "c1", name: "read_file", args: '{"filepath":"b"}' },
    ]);
  });
});
