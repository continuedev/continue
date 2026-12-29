// File name: AskQuestion.tsx
// © 2026 Schwarzemona All rights reserved.
import type { ToolCallState } from "core";
import { useState } from "react";
import { Button } from "../../../components/ui/Button";
import { useAppDispatch } from "../../../redux/hooks";
import { respondToQuestionThunk } from "../../../redux/thunks/respondToQuestion";

interface AskQuestionProps {
  toolCallState: ToolCallState;
}

/**
 * ask_question ツール呼び出しの対話 UI。
 * "calling" 中は選択肢ボタンと自由記述入力を表示し、回答すると
 * respondToQuestionThunk がツール呼び出しを確定して会話を再開する。
 */
export function AskQuestion({ toolCallState }: AskQuestionProps) {
  const dispatch = useAppDispatch();
  const [customAnswer, setCustomAnswer] = useState("");

  const question: string = toolCallState.parsedArgs?.question ?? "";
  const options: string[] = Array.isArray(toolCallState.parsedArgs?.options)
    ? (toolCallState.parsedArgs.options as string[])
    : [];
  const defaultAnswer: string | undefined =
    toolCallState.parsedArgs?.defaultAnswer;

  const waitingForAnswer =
    toolCallState.status === "calling" && !toolCallState.output?.length;
  const answered = !!toolCallState.output?.length;

  const submitAnswer = (answer: string) => {
    if (!answer.trim()) {
      return;
    }
    void dispatch(
      respondToQuestionThunk({
        toolCallId: toolCallState.toolCallId,
        answer,
      }),
    );
  };

  const submitCustomOrDefault = () => {
    const answer = customAnswer.trim() || defaultAnswer;
    if (answer) {
      submitAnswer(answer);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="ask-question">
      <div className="text-foreground wrap-break-word">{question}</div>

      {answered && (
        <div className="text-description" data-testid="ask-question-answer">
          {toolCallState.output?.map((item) => item.content).join("\n")}
        </div>
      )}

      {waitingForAnswer && (
        <>
          {options.length > 0 && (
            <div className="flex flex-col items-start gap-1">
              {options.map((option, index) => {
                const optionKey = `option-${index}-${option}`;
                return (
                  <Button
                    key={optionKey}
                    variant="outline"
                    size="sm"
                    className="max-w-full text-left"
                    data-testid={`ask-question-option-${index}`}
                    onClick={() => {
                      submitAnswer(option);
                    }}
                  >
                    <span className="text-lightgray mr-1">{index + 1}.</span>
                    <span className="wrap-break-word">{option}</span>
                  </Button>
                );
              })}
            </div>
          )}
          <div className="flex flex-row gap-1">
            <input
              type="text"
              className="text-foreground bg-input border-description min-w-0 flex-1 rounded border border-solid px-2 py-1"
              placeholder={
                defaultAnswer
                  ? `自由記述で回答(空で送信: "${defaultAnswer}")`
                  : "自由記述で回答"
              }
              value={customAnswer}
              data-testid="ask-question-input"
              onChange={(e) => {
                setCustomAnswer(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  submitCustomOrDefault();
                }
              }}
            />
            <Button
              variant="primary"
              size="sm"
              data-testid="ask-question-submit"
              disabled={!(customAnswer.trim() || defaultAnswer)}
              onClick={() => {
                submitCustomOrDefault();
              }}
            >
              送信
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
