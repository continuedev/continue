import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { services } from "../../services/index.js";
import { messageQueue } from "../../stream/messageQueue.js";

import {
  ENTER,
  ESC,
  heldTurn,
  messageText,
  registerFlowServices,
  renderFlow,
  resetFlowState,
  ScriptedLlm,
  textTurn,
  type,
  waitUntil,
} from "./TUIChat.flowHarness.js";

function historyTexts(): string[] {
  return services.chatHistory.getHistory().map((item) => {
    const content = item.message.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
    }
    return "";
  });
}

describe("TUIChat - /btw side question", () => {
  beforeEach(resetFlowState);
  afterEach(resetFlowState);

  it("answers above the input and does not write the history", async () => {
    const llm = new ScriptedLlm([
      textTurn("hello from the model"),
      textTurn("Paris is the capital."),
    ]);
    await registerFlowServices({ llm });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "hi");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => ui.allOutput().includes("hello from the model"),
        "the reply",
        ui.lastFrame,
      );

      await type(ui.stdin, "/btw what is the capital of France?");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => (ui.lastFrame() ?? "").includes("Paris is the capital."),
        "the side answer",
        ui.lastFrame,
      );

      const frame = ui.lastFrame() ?? "";
      expect(frame).toContain("/btw what is the capital of France?");
      expect(frame).toContain("Esc to dismiss");
      expect(historyTexts().some((text) => text.includes("/btw"))).toBe(false);
      expect(
        historyTexts().some((text) => text.includes("Paris is the capital.")),
      ).toBe(false);
      expect(messageQueue.getQueueLength()).toBe(0);

      const side = llm.requests[1];
      expect(side.tools).toEqual([]);
      expect(messageText(side.messages.at(-1)!)).toContain(
        "what is the capital of France?",
      );
      expect(messageText(side.messages.at(-1)!)).toContain("Do not call tools");

      await type(ui.stdin, "and then?");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => llm.requests.length === 3,
        "the next turn",
        ui.lastFrame,
      );
      const next = llm.requests[2].messages.map(messageText).join("\n");
      expect(next).not.toContain("what is the capital of France?");
      expect(next).not.toContain("Paris is the capital.");
    } finally {
      ui.unmount();
    }
  });

  it("runs immediately while the agent works and does not queue or stop the turn", async () => {
    const first = heldTurn(textTurn("first reply"));
    const llm = new ScriptedLlm([first.turn, textTurn("The mock file.")]);
    await registerFlowServices({ llm });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "start");
      await type(ui.stdin, ENTER);
      await first.started;

      const historyBefore = services.chatHistory.getHistory().length;
      await type(ui.stdin, "/btw what file is open?");
      await type(ui.stdin, ENTER);

      await waitUntil(
        () => (ui.lastFrame() ?? "").includes("The mock file."),
        "the side answer while the turn is held",
        ui.lastFrame,
      );
      expect(first.wasAborted()).toBe(false);
      expect(messageQueue.getQueueLength()).toBe(0);
      expect(services.chatHistory.getHistory().length).toBe(historyBefore);
      expect(llm.requests).toHaveLength(2);
      expect(llm.requests[1].tools).toEqual([]);

      await type(ui.stdin, ESC);
      await waitUntil(
        () => !(ui.lastFrame() ?? "").includes("The mock file."),
        "the side answer to dismiss",
        ui.lastFrame,
      );
      expect(first.wasAborted()).toBe(false);

      first.release();
      await waitUntil(
        () => ui.allOutput().includes("first reply"),
        "the original turn to finish",
        ui.lastFrame,
      );
    } finally {
      ui.unmount();
    }
  });

  it("asks for a question when /btw is empty", async () => {
    const llm = new ScriptedLlm([textTurn("unused")]);
    await registerFlowServices({ llm });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "/btw");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => (ui.lastFrame() ?? "").includes("Type a question after /btw."),
        "the empty /btw notice",
        ui.lastFrame,
      );
      expect(llm.requests).toHaveLength(0);
      expect(historyTexts().some((text) => text.includes("/btw"))).toBe(false);
    } finally {
      ui.unmount();
    }
  });
});
