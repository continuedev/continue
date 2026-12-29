// File name: toolCallDeltas.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it } from "vitest";
import type { ToolCall, ToolCallDelta } from "../index";
import { accumulateToolCallDeltas } from "./toolCallDeltas";

describe("accumulateToolCallDeltas", () => {
  it("creates a tool call from an id-bearing delta", () => {
    const accumulated: ToolCall[] = [];
    accumulateToolCallDeltas(
      [
        {
          id: "tc1",
          type: "function",
          function: { name: "read_file", arguments: '{"filepath":' },
        },
      ],
      accumulated,
    );
    expect(accumulated).toHaveLength(1);
    expect(accumulated[0].id).toBe("tc1");
    expect(accumulated[0].function.name).toBe("read_file");
    expect(accumulated[0].function.arguments).toBe('{"filepath":');
  });

  it("appends argument fragments to the most recent tool call", () => {
    const accumulated: ToolCall[] = [];
    accumulateToolCallDeltas(
      [
        {
          id: "tc1",
          type: "function",
          function: { name: "read_file", arguments: '{"filepath":' },
        },
        { function: { arguments: '"a.txt"}' } },
      ],
      accumulated,
    );
    expect(accumulated).toHaveLength(1);
    expect(accumulated[0].function.arguments).toBe('{"filepath":"a.txt"}');
  });

  it("matches id-bearing deltas by id for parallel tool calls", () => {
    const accumulated: ToolCall[] = [];
    const deltas: ToolCallDelta[] = [
      { id: "a", function: { name: "ls", arguments: "" } },
      { id: "b", function: { name: "grep_file", arguments: "{}" } },
      { id: "a", function: { arguments: '{"dirPath":"x"}' } },
    ];
    accumulateToolCallDeltas(deltas, accumulated);
    expect(accumulated).toHaveLength(2);
    expect(accumulated[0].function.arguments).toBe('{"dirPath":"x"}');
    expect(accumulated[1].function.arguments).toBe("{}");
  });

  it("ignores id-less deltas when no tool call exists yet", () => {
    const accumulated: ToolCall[] = [];
    accumulateToolCallDeltas([{ function: { arguments: "x" } }], accumulated);
    expect(accumulated).toHaveLength(0);
  });

  it("does not append to arguments that already parse as JSON", () => {
    const accumulated: ToolCall[] = [];
    accumulateToolCallDeltas(
      [
        { id: "a", function: { name: "ls", arguments: '{"a":1}' } },
        { id: "a", function: { arguments: '{"a":1}' } },
      ],
      accumulated,
    );
    expect(accumulated[0].function.arguments).toBe('{"a":1}');
  });
});
