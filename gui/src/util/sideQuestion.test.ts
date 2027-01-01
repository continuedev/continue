import { JSONContent } from "@tiptap/core";
import { parseSideQuestion } from "./sideQuestion";

function typed(text: string): JSONContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

function promptBlock(name: string, rest: string): JSONContent {
  return {
    type: "doc",
    content: [
      {
        type: "prompt-block",
        attrs: { item: { name } },
      },
      {
        type: "paragraph",
        content: rest ? [{ type: "text", text: rest }] : [],
      },
    ],
  };
}

describe("parseSideQuestion", () => {
  it("reads /btw and the question from typed text", () => {
    expect(parseSideQuestion(typed("/btw what did we change?"))).toEqual({
      kind: "question",
      question: "what did we change?",
    });
  });

  it("treats /btw with no question as empty", () => {
    expect(parseSideQuestion(typed("/btw"))).toEqual({ kind: "empty" });
    expect(parseSideQuestion(typed("/btw   "))).toEqual({ kind: "empty" });
  });

  it("reads a slash-command prompt block named btw", () => {
    expect(
      parseSideQuestion(promptBlock("btw", "why is the cache warm?")),
    ).toEqual({
      kind: "question",
      question: "why is the cache warm?",
    });
  });

  it("leaves ordinary messages alone", () => {
    expect(parseSideQuestion(typed("please fix /btw in the docs"))).toEqual({
      kind: "none",
    });
    expect(parseSideQuestion(typed("/init"))).toEqual({ kind: "none" });
  });
});
