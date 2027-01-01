import { useAppDispatch, useAppSelector } from "../../../../redux/hooks";
import { retryNow } from "../../../../redux/thunks/turnWaits";
import { GeneratingIndicator } from "./GeneratingIndicator";
import { useStreamActivity } from "./useStreamActivity";

interface StreamingToolbarProps {
  /** `fromKeyboard`: Enter or Space on the button, not a pointer click */
  onStop: (fromKeyboard: boolean) => void;
  displayText?: string;
}

// The test ids the earlier lines had, kept for the tests and the bench
const TEST_IDS: Partial<Record<string, string>> = {
  reading: "prompt-progress",
  held: "recovery-hold",
  retrying: "retry-notice",
};

export function StreamingToolbar({
  onStop,
  displayText = "Stop",
}: StreamingToolbarProps) {
  // What the agent is doing: waiting, reading the prompt, thinking, writing a
  // reply or a tool call, running a tool (util/streamActivity.ts)
  const activity = useStreamActivity();
  const dispatch = useAppDispatch();
  // The wait before an overloaded request is sent again can be cut short
  const canRetryNow = useAppSelector(
    (state) => !!state.session.retryNotice?.local,
  );

  return (
    <div className="flex w-full min-w-0 items-center justify-between gap-2">
      <GeneratingIndicator
        text={activity.text}
        hint={activity.hint}
        hintDetail={activity.hintDetail}
        phase={activity.phase}
        testId={TEST_IDS[activity.phase] ?? "stream-activity"}
      />
      {canRetryNow && (
        <button
          type="button"
          onClick={() => void dispatch(retryNow())}
          className="min-h-6 shrink-0 cursor-pointer border-none bg-transparent px-1.5 py-0.5 text-2xs hover:brightness-125"
        >
          <span className="text-description">Retry now</span>
        </button>
      )}
      <button
        type="button"
        // A click is a deliberate pointer action and stops at once; Enter or
        // Space on the button asks first, as every stop key does (NI8). Esc
        // on an empty input is the shortcut.
        onClick={(event) => onStop(event.detail === 0)}
        aria-keyshortcuts="Escape"
        title="Stop the response (Esc on an empty input asks first)"
        // The line beside it truncates; the button keeps its place and size
        className="min-h-6 shrink-0 cursor-pointer border-none bg-transparent px-1.5 py-0.5 text-2xs hover:brightness-125"
      >
        <span className="text-description">{displayText}</span>
      </button>
    </div>
  );
}
