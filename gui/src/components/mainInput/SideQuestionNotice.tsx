import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { dismissSideQuestion } from "../../redux/thunks/askSideQuestion";
import { NoticeBar } from "./NoticeBar";

/**
 * The `/btw` answer: shown above the input, dismissed by the person, never
 * written to the conversation.
 */
export function SideQuestionNotice() {
  const dispatch = useAppDispatch();
  const side = useAppSelector((s) => s.ui.sideQuestion);
  if (!side) return null;

  const body =
    side.status === "error"
      ? (side.error ?? "The side question failed.")
      : side.answer || (side.status === "loading" ? "Answering…" : "");

  return (
    <NoticeBar
      testId="side-question-notice"
      onDismiss={() => {
        void dispatch(dismissSideQuestion());
      }}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
        {side.question ? (
          <span className="text-description">/btw {side.question}</span>
        ) : null}
        <span
          data-testid="side-question-answer"
          className="whitespace-pre-wrap text-foreground"
        >
          {body}
        </span>
      </div>
    </NoticeBar>
  );
}
