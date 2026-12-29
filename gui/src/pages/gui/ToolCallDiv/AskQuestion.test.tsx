// File name: AskQuestion.test.tsx
// © 2026 Schwarzemona All rights reserved.
import { fireEvent, render, screen } from "@testing-library/react";
import type { ToolCallState } from "core";
import { describe, expect, it, vi } from "vitest";
import { AskQuestion } from "./AskQuestion";

const mockDispatch = vi.fn();

vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mockDispatch,
}));

function makeToolCallState(
  overrides: Partial<ToolCallState> = {},
): ToolCallState {
  return {
    toolCallId: "tc1",
    toolCall: {
      id: "tc1",
      type: "function",
      function: { name: "ask_question", arguments: "{}" },
    },
    status: "calling",
    parsedArgs: {
      question: "どの方針で進めますか?",
      options: ["方針A", "方針B"],
    },
    ...overrides,
  };
}

describe("AskQuestion", () => {
  it("renders question, options and free-form input while waiting", () => {
    render(<AskQuestion toolCallState={makeToolCallState()} />);

    expect(screen.getByText("どの方針で進めますか?")).toBeDefined();
    expect(screen.getByTestId("ask-question-option-0").textContent).toContain(
      "方針A",
    );
    expect(screen.getByTestId("ask-question-option-1").textContent).toContain(
      "方針B",
    );
    expect(screen.getByTestId("ask-question-input")).toBeDefined();
  });

  it("dispatches an answer when an option is clicked", () => {
    render(<AskQuestion toolCallState={makeToolCallState()} />);

    fireEvent.click(screen.getByTestId("ask-question-option-1"));

    expect(mockDispatch).toHaveBeenCalledTimes(1);
    const dispatched = mockDispatch.mock.calls[0][0];
    expect(typeof dispatched).toBe("function");
  });

  it("submits the default answer when the input is empty", () => {
    render(
      <AskQuestion
        toolCallState={makeToolCallState({
          parsedArgs: {
            question: "続行しますか?",
            options: [],
            defaultAnswer: "はい",
          },
        })}
      />,
    );

    const submit = screen.getByTestId("ask-question-submit");
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });

  it("shows the recorded answer instead of inputs once answered", () => {
    render(
      <AskQuestion
        toolCallState={makeToolCallState({
          status: "done",
          output: [
            {
              name: "ユーザーの回答",
              description: "Ask Question への回答",
              content: 'ユーザーが選択肢 1 を選択: "方針A"',
              hidden: false,
            },
          ],
        })}
      />,
    );

    expect(screen.getByTestId("ask-question-answer").textContent).toContain(
      'ユーザーが選択肢 1 を選択: "方針A"',
    );
    expect(screen.queryByTestId("ask-question-input")).toBeNull();
  });
});
