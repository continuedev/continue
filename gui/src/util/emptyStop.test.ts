import { describe, expect, it } from "vitest";

import { emptyStopDetail, modelTurnLacksReply } from "./emptyStop";

const user = { message: { role: "user", content: "hi" } };

describe("modelTurnLacksReply", () => {
  it("is true when the only text is thinking", () => {
    expect(
      modelTurnLacksReply([
        user,
        { message: { role: "thinking", content: "The last word is Goodbye." } },
      ]),
    ).toBe(true);
  });

  it("is false when the assistant answered or called a tool", () => {
    expect(
      modelTurnLacksReply([
        user,
        { message: { role: "thinking", content: "looking" } },
        { message: { role: "assistant", content: "Goodbye" } },
      ]),
    ).toBe(false);
    expect(
      modelTurnLacksReply([
        user,
        {
          message: { role: "assistant", content: "" },
          toolCallStates: [{}],
        },
      ]),
    ).toBe(false);
  });

  it("is false when the history still ends on the person or a tool result", () => {
    expect(modelTurnLacksReply([user])).toBe(false);
    expect(
      modelTurnLacksReply([
        user,
        { message: { role: "assistant", content: "" }, toolCallStates: [{}] },
        { message: { role: "tool", content: "Hello from the readme." } },
      ]),
    ).toBe(false);
  });
});

describe("emptyStopDetail", () => {
  it("names the output limit when the stop is the cap", () => {
    expect(
      emptyStopDetail({
        history: [user, { message: { role: "assistant", content: "" } }],
        stopReason: "max_tokens",
        maxTokens: 300,
        contextLength: 32768,
      }),
    ).toBe(
      "The model stopped without a reply because the output limit was reached (300 tokens). The context window in use is 32768 tokens. Change either under Models → Configure → Context & cost.",
    );
  });

  it("names the context window when the reply ran into it", () => {
    expect(
      emptyStopDetail({
        history: [user, { message: { role: "assistant", content: "" } }],
        stopReason: "model_context_window_exceeded",
        maxTokens: 64000,
        askedMaxTokens: 128000,
        contextLength: 100000,
      }),
    ).toBe(
      "The model stopped because the reply hit the context window (100000 tokens). The output cap sent with the request was 64000 tokens.",
    );
  });

  it("says the turn stopped, and that reasoning is not the reply", () => {
    expect(
      emptyStopDetail({
        history: [
          user,
          {
            message: {
              role: "thinking",
              content:
                'The first word of README.md is "Hello" and the last word is "Goodbye".',
            },
          },
        ],
        stopReason: "end_turn",
      }),
    ).toBe(
      "The model stopped without a reply and without a tool call. Reasoning from this turn is not a reply. Stop reason: end_turn.",
    );
  });

  it("matches a limit stop in whatever case the provider wrote it", () => {
    const history = [user, { message: { role: "assistant", content: "" } }];
    expect(
      emptyStopDetail({
        history,
        stopReason: "MAX_TOKENS",
        maxTokens: 300,
        contextLength: 32768,
      }),
    ).toBe(
      emptyStopDetail({
        history,
        stopReason: "max_tokens",
        maxTokens: 300,
        contextLength: 32768,
      }),
    );
    expect(
      emptyStopDetail({
        history,
        stopReason: "Model_Context_Window_Exceeded",
        maxTokens: 64000,
        contextLength: 100000,
      }),
    ).toBe(
      "The model stopped because the reply hit the context window (100000 tokens). The output cap sent with the request was 64000 tokens.",
    );
  });

  it("says the reply was filtered for a filter, guardrail or refusal stop", () => {
    const history = [user, { message: { role: "assistant", content: "" } }];
    for (const stopReason of [
      "content_filter",
      "refusal",
      "content_filtered",
      "guardrail_intervened",
      "GUARDRAIL_INTERVENED",
    ]) {
      expect(emptyStopDetail({ history, stopReason })).toBe(
        "The model stopped without a reply because the reply was filtered: " +
          "a content filter, a guardrail or the model's own refusal held it back. " +
          "Sending the same request again will most likely be filtered again. " +
          `Stop reason: ${stopReason}.`,
      );
    }
  });

  it("says nothing when the turn has an answer", () => {
    expect(
      emptyStopDetail({
        history: [user, { message: { role: "assistant", content: "4" } }],
        stopReason: "end_turn",
      }),
    ).toBeUndefined();
  });
});

describe("a stop the provider explained", () => {
  it("is what is shown, even after a partial reply", () => {
    for (const content of ["", "par"]) {
      expect(
        emptyStopDetail({
          history: [user, { message: { role: "assistant", content } }],
          stopReason: "content_filter",
          stopDetail: "Gemini held the reply back.",
        }),
      ).toBe("Gemini held the reply back.");
    }
  });
});
