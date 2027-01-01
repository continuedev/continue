import { describe, expect, it } from "vitest";
import { endsInTextToolCall, isLeakedToolCall } from "./toolDialectLeak.js";

/** A whole headless reply seen from Qwen3 Coder 30B on Bedrock (release test). */
export const QWEN_REPLY = `I need to use the correct tool call format. Let me read the file first to see its contents.

<function=Read>
<parameter=filepath>
notes.txt
</parameter>
</function>
</tool_call>`;

const CALL = QWEN_REPLY.slice(QWEN_REPLY.indexOf("<function="));
const knownTools = ["Read", "Write"];
const ends = (content: string) => endsInTextToolCall({ content, knownTools });
const leaked = (content: string) => isLeakedToolCall({ content, knownTools });

describe("a reply that ends in a tool call written as text", () => {
  it.each([
    ["the reply seen", QWEN_REPLY],
    ["with the opening wrapper", `<tool_call>\n${CALL}`],
    ["without any wrapper", CALL.replace("\n</tool_call>", "")],
    ["cut off inside a value", "<function=Read>\n<parameter=filepath>\nnot"],
    [
      "cut off after the function tag",
      "Reading it.\n\n<tool_call>\n<function=Read>",
    ],
    [
      "without closing tags",
      "<function=Read>\n<parameter=filepath>\nnotes.txt",
    ],
    ["several calls", `${CALL}\n<tool_call>\n${CALL}`],
    [
      "a value over several lines that quotes a closing tag",
      "<function=Write>\n<parameter=path>\na.md\n</parameter>\n<parameter=content>\none\n</parameter> is a tag\ntwo\n</parameter>\n</function>",
    ],
    [
      "a second call cut off after a finished one",
      `${CALL}\n<function=Write>\n<parameter=content>\nhello`,
    ],
  ])("%s", (_name, content) => {
    expect(leaked(content)).toBe(true);
    expect(ends(content)).toBe(true);
  });

  it.each([
    [
      "a call followed by an answer",
      `${CALL}\n\nThat is how the file writes it, so nothing is wrong.`,
    ],
    ["a fenced example", "The form is:\n\n```xml\n" + CALL + "\n```"],
    ["inline code", "Write `<function=Read>` to read."],
    ["reasoning only", `<think>\n${CALL}\n</think>\nDone.`],
    ["a report", "I read notes.txt."],
    [
      "a tool that was not offered, naming an offered one in a value",
      "<function=Delete>\n<parameter=why>\nRead\n</parameter>\n</function>",
    ],
  ])("is not %s", (_name, content) => {
    expect(ends(content)).toBe(false);
  });

  it("is not nudged for a tool that was not offered", () => {
    expect(
      leaked(
        "<function=Delete>\n<parameter=why>\nRead\n</parameter>\n</function>",
      ),
    ).toBe(false);
  });

  it("is nothing when no tool was offered, or the reply made a real call", () => {
    expect(endsInTextToolCall({ content: CALL, knownTools: [] })).toBe(false);
    expect(
      endsInTextToolCall({
        content: CALL,
        knownTools,
        toolCalls: [{ name: "Read", arguments: "{}" }],
      }),
    ).toBe(false);
  });
});

describe("a leaked call whose arguments quote a function tag", () => {
  const tools = ["Edit", "Read"];
  const hermes = (value: string) =>
    `<tool_call>{"name":"Edit","arguments":{"path":"a.md","new_string":${JSON.stringify(value)}}}</tool_call>`;

  it.each([
    ["a tag in a value", hermes("use <function=foo> here")],
    ["an empty function in a value", hermes("<function=foo></function>")],
    [
      "a whole function-tag call in a value",
      hermes("<function=foo>\n<parameter=a>\n1\n</parameter>\n</function>"),
    ],
    [
      "a bare JSON object",
      '{"name":"Edit","arguments":{"new_string":"<function=foo></function>"}}',
    ],
    ["a pythonic call", '[Edit(new_string="<function=foo></function>")]'],
    [
      "a Mistral call",
      '[TOOL_CALLS][{"name":"Edit","arguments":{"new_string":"<function=foo>"}}]',
    ],
  ])("is still a leak: %s", (_name, content) => {
    expect(isLeakedToolCall({ content, knownTools: tools })).toBe(true);
    expect(endsInTextToolCall({ content, knownTools: tools })).toBe(true);
  });
});

describe("a call followed by a leaked end-of-turn token", () => {
  const hermes = '<tool_call>{"name":"Read","arguments":{}}</tool_call>';

  it.each([
    ["im_end", `${hermes}<|im_end|>`],
    ["eot_id", `${hermes}<|eot_id|>`],
    ["Qwen </s>", `${CALL}</s>`],
    [
      "DeepSeek end of sentence",
      "<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>Read<｜tool▁sep｜>{}<｜tool▁call▁end｜><｜tool▁calls▁end｜><｜end▁of▁sentence｜>",
    ],
    ["two tokens", `${hermes}\n<|im_end|>\n<|endoftext|>`],
    ["a bare bracket form", '[TOOL_CALLS][{"name":"Read"}]</s>'],
    [
      "a Hermes call cut off inside a string",
      '<tool_call>{"name":"Write","arguments":{"content":"hello wor',
    ],
    [
      "a Hermes call cut off after a finished one",
      `${hermes}\n<tool_call>\n{"name":"Write","arguments":{`,
    ],
  ])("ends in a call: %s", (_name, content) => {
    expect(leaked(content)).toBe(true);
    expect(ends(content)).toBe(true);
  });
});

describe("a final report that shows tool-call markup", () => {
  const tools = ["Read", "Edit", "Bash", "Write"];
  const hermes = '<tool_call>{"name":"Read","arguments":{}}</tool_call>';
  const check = (content: string) => ({
    ends: endsInTextToolCall({ content, knownTools: tools }),
    leaked: isLeakedToolCall({ content, knownTools: tools }),
  });

  it.each([
    [
      "in a fence, at the end",
      `I fixed the parser and all tests pass. Read now accepts this form:\n\n\`\`\`xml\n${CALL}\n\`\`\``,
    ],
    [
      "in a fence, in the middle",
      `Done. The Edit tool gets:\n\n\`\`\`\n${hermes}\n\`\`\`\n\nAll 12 tests pass.`,
    ],
    ["in a fence cut off at the end", `Example for Read:\n\n\`\`\`\n${CALL}`],
    [
      "in inline code",
      "Done. Read now handles `<function=Read>` and `<parameter=filepath>`, and `[TOOL_CALLS]` too.",
    ],
    [
      "as an inline call",
      'I ran `Bash("npm test")` and it passed. The reply ends with `<tool_call>{"name":"Read"}</tool_call>`',
    ],
  ])("is neither nudged nor failed: %s", (_name, content) => {
    expect(check(content)).toEqual({ ends: false, leaked: false });
  });

  it.each([
    [
      "a parameter tag in prose",
      "Done. I added the Read case and the JSX <parameter=name> note. All tests pass and Read works.",
    ],
    [
      "a function tag in prose",
      "The parser now takes <function=Read> followed by <parameter=filepath> tags. All tests pass.",
    ],
    [
      "a function tag ending a sentence",
      "Read is now parsed when a reply writes <function=Read>",
    ],
    [
      "calls summarised in a paragraph",
      'Bash("npm test") exited 0 and Edit("a.ts") applied (2 hunks)',
    ],
    [
      "a Mistral call, then an explanation",
      '[TOOL_CALLS][{"name":"Read","arguments":{}}] is what I would send (see above)',
    ],
    [
      "a Llama function tag, then an answer",
      '<function=Read>{"path":"a"} I cannot call tools here, but the answer is 42.',
    ],
    [
      "a Hermes call, then an answer ending in a bracket",
      `${hermes}\n\nThat is the form Read expects (see the docs).`,
    ],
    [
      "a finished call, then prose that names a tag",
      `${CALL}\nThe <parameter=filepath> tag holds the path (notes.txt)`,
    ],
    [
      "a call in an indented code block",
      `The form Read takes is:\n\n    <function=Read>\n    <parameter=filepath>\n    notes.txt\n    </parameter>\n    </function>`,
    ],
    ["a finished call, then an inline code answer", `${hermes}\n\n\`42\``],
    [
      "a finished call, then a fenced output",
      `${hermes}\n\n\`\`\`\nok\n\`\`\``,
    ],
  ])("is not failed: %s", (_name, content) => {
    expect(check(content).ends).toBe(false);
  });
});
