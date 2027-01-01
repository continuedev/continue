import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { resumeSession } from "../../redux/sessions/runControl";
import { pinToShown } from "../../redux/thunks/sendSessionInput";
import { NoticeAction } from "./NoticeBar";

/**
 * Above the input while the chat is paused (it was left with the setting to
 * pause, `ui.sessionsOnSwitch`): what that means, and Resume. It stays until
 * the pause is lifted, so it has no Dismiss.
 */
export function PausedNotice() {
  const dispatch = useAppDispatch();
  const run = useAppSelector((s) => s.session.run);
  const reached = run?.pausedAt !== undefined;
  if (!reached && !run?.pauseRequested) return null;
  return (
    <div
      role="status"
      data-testid="paused-notice"
      className="mx-1 mb-1 flex flex-wrap items-center gap-x-1 gap-y-0 rounded border border-solid border-border bg-transparent py-0.5 pl-2 text-xs text-description"
    >
      <span>
        {reached
          ? "This chat is paused: the agent sends nothing more until you resume it."
          : "Pausing this chat: what is running finishes first."}
      </span>
      <NoticeAction
        testId="paused-resume"
        title="Carries on from where the chat paused"
        onClick={() => void dispatch(pinToShown(resumeSession()))}
      >
        Resume
      </NoticeAction>
    </div>
  );
}
