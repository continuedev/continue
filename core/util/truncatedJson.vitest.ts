import { describe, expect, test } from "vitest";
import {
  incompleteToolCallResult,
  interruptedToolCallResult,
  invalidArgumentsResult,
  isTruncatedJson,
  losslessJsonObject,
  stoppedForLength,
  truncatedToolCallResult,
} from "./truncatedJson.js";

describe("isTruncatedJson", () => {
  test("a complete object is not truncated", () => {
    expect(isTruncatedJson('{"filepath":"a.ts","contents":"x"}')).toBe(false);
    expect(isTruncatedJson('{"a":[1,{"b":"}"}]}')).toBe(false);
    expect(isTruncatedJson("")).toBe(false);
  });

  test("arguments that stop inside a string or an open value are", () => {
    expect(isTruncatedJson('{"filepath":"a.ts","contents":"line 1\\nli')).toBe(
      true,
    );
    expect(isTruncatedJson('{"a":1,')).toBe(true);
    expect(isTruncatedJson('{"a":[1,2')).toBe(true);
  });

  test("braces and escaped quotes inside a string do not count", () => {
    expect(isTruncatedJson('{"c":"{{{ \\" ["}')).toBe(false);
    expect(isTruncatedJson('{"c":"a\\"')).toBe(true);
  });

  test("complete but malformed JSON is left to the lenient parser", () => {
    expect(isTruncatedJson('{"a":1,}')).toBe(false);
  });

  test("the message says nothing was written and how to go on", () => {
    const text = truncatedToolCallResult("create_new_file", 4096);
    expect(text).toContain("output limit of 4096 tokens");
    expect(text).toContain("nothing was written");
    expect(text).toContain("Make each call well under the limit");
    expect(text).toContain("append set to true");
    expect(truncatedToolCallResult("multi_edit", undefined)).not.toContain(
      "append",
    );
  });
});

describe("stoppedForLength", () => {
  test("is true for the output-limit stop reasons", () => {
    expect(stoppedForLength("max_tokens")).toBe(true);
    expect(stoppedForLength("length")).toBe(true);
    expect(stoppedForLength("model_context_window_exceeded")).toBe(true);
    expect(stoppedForLength("MAX_TOKENS")).toBe(true);
  });

  test("is false for a reply that ended for another reason", () => {
    expect(stoppedForLength("tool_use")).toBe(false);
    expect(stoppedForLength("tool_calls")).toBe(false);
    expect(stoppedForLength("end_turn")).toBe(false);
    expect(stoppedForLength("stop")).toBe(false);
  });

  test("is undefined when no reason was reported", () => {
    expect(stoppedForLength(undefined)).toBeUndefined();
    expect(stoppedForLength(null)).toBeUndefined();
    expect(stoppedForLength("")).toBeUndefined();
  });
});

describe("incompleteToolCallResult", () => {
  test("says it was not the output limit and how to build the call differently", () => {
    const text = incompleteToolCallResult("multi_edit");
    expect(text).toContain("multi_edit");
    expect(text).toContain("nothing was written");
    expect(text).toContain("not the output limit");
    expect(text).toContain(
      "Build the call differently: make it the only tool call in the reply, and put fewer edits in each multi_edit call",
    );
    expect(text).not.toMatch(/send the same call|again/i);
  });

  test("the 2nd in a row changes the call's shape, by tool", () => {
    expect(incompleteToolCallResult("multi_edit", 2)).toContain(
      "This is the 2nd multi_edit call in a row to arrive incomplete, so calls of this shape are not arriving whole. Send one edit per multi_edit call",
    );
    expect(incompleteToolCallResult("edit_existing_file", 2)).toContain(
      "Make the change with single_find_and_replace instead",
    );
    expect(incompleteToolCallResult("create_new_file", 2)).toContain(
      "only its first 50 lines",
    );
  });

  test("from the 3rd it says to stop and tell the person", () => {
    expect(incompleteToolCallResult("Edit", 3)).toContain(
      "This is the 3rd Edit call in a row to arrive incomplete. Stop calling Edit: tell the person",
    );
  });
});

describe("interruptedToolCallResult", () => {
  test("the first says how to make the call shorter; the 2nd says stop", () => {
    expect(interruptedToolCallResult("create_new_file")).toContain(
      "A long call is the one most exposed to a closed connection: create the file with its first part",
    );
    expect(interruptedToolCallResult("create_new_file", 2)).toContain(
      "This is the 2nd call in a row cut off this way. Stop and tell the person",
    );
  });
});

describe("losslessJsonObject", () => {
  test("repairs only what has one reading", () => {
    expect(losslessJsonObject('{"a":[1,2,],"b":"x,}",}')).toEqual({
      a: [1, 2],
      b: "x,}",
    });
    expect(losslessJsonObject('{"a":"1\n\t2"}')).toEqual({ a: "1\n\t2" });
  });

  test.each([
    '{"a":1,"b":True}',
    '{"a":1}{"b":2}',
    '{"a":1,,}',
    "{,}",
    '{"a":[,]}',
    '{"a":"nee',
    '{"a":1,',
    "[1,2,]",
  ])("reads nothing from %s", (text) => {
    expect(losslessJsonObject(text)).toBeUndefined();
  });
});

describe("invalidArgumentsResult", () => {
  test("says what to change, then another shape, then to stop", () => {
    expect(invalidArgumentsResult("grep_search")).toContain(
      "true, false and null in lower case",
    );
    expect(invalidArgumentsResult("multi_edit", 2)).toContain(
      "Send one edit per multi_edit call",
    );
    expect(invalidArgumentsResult("multi_edit", 3)).toContain(
      "Stop calling multi_edit",
    );
  });
});
