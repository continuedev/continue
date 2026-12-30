import { useCallback, useEffect, useId, useRef } from "react";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import type {
  InterruptAction,
  InterruptConfirmRequest,
} from "../redux/slices/uiSlice";
import {
  answerInterruptConfirm,
  isInterruptStillNeeded,
  selectRunningWork,
  type LeaveAnswer,
  type RunningWork,
} from "../redux/thunks/interruptConfirm";
import { selectBackgroundWork } from "../redux/sessions/leaveForNewWindow";
import { KEY_ARM_MS } from "./a11y/focusWaiting";

/**
 * A key pressed this soon after the question opened does not answer it: a
 * key that was already held, or a second press of the one that opened it.
 */
export const INTERRUPT_CONFIRM_ARM_MS = KEY_ARM_MS;

/** How many prompts show each question, so the last one gone closes it. */
const mounted = new Map<number, number>();

interface Copy {
  title: string;
  confirm: string;
  keep: string;
  verb: string;
}

const COPY: Record<InterruptAction, Copy> = {
  stop: {
    title: "Stop the response?",
    confirm: "Stop",
    keep: "Keep going",
    verb: "stop",
  },
  stopRunning: {
    title: "Stop the response?",
    confirm: "Stop and end it",
    keep: "Keep going",
    verb: "stop and end it",
  },
  newSession: {
    title: "Stop the agent and start a new chat?",
    confirm: "Stop and start new",
    keep: "Keep working",
    verb: "stop and start a new chat",
  },
  openSession: {
    title: "Stop the agent and open the other chat?",
    confirm: "Stop and open",
    keep: "Keep working",
    verb: "stop and open it",
  },
  switchTab: {
    title: "Stop the agent and switch tabs?",
    confirm: "Stop and switch",
    keep: "Keep working",
    verb: "stop and switch",
  },
  newWindow: {
    title: "Stop the chats in the background and open a new window?",
    confirm: "Stop and open",
    keep: "Keep working",
    verb: "stop and open it",
  },
};

/** The titles when the setting is to ask what happens to the chat (`chooseLeave`) */
const LEAVE_TITLE: Partial<Record<InterruptAction, string>> = {
  newSession: "Start a new chat. What about this one?",
  openSession: "Open the other chat. What about this one?",
  switchTab: "Switch tabs. What about this chat?",
};

const LEAVE_COPY = {
  confirm: "Keep running",
  keep: "Stay",
  hint: "Enter to keep it running · Esc to stay",
};

/** What is running, as the first sentence of a session switch's question. */
export function describeRunningWork(work: RunningWork | undefined): string {
  if (!work) return "The agent is working in this chat.";
  const parts: string[] = [];
  if (work.streaming) parts.push("the agent is still writing its reply");
  else if (work.running) parts.push("an action is running");
  else if (work.awaitingApproval) {
    parts.push("an action is waiting for your approval");
  }
  if (work.loop) parts.push("a loop is running");
  const text = parts.join(", and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The running-tool sentence of the "stopRunning" question. */
export function runningToolDetail(running: number | undefined): string {
  const what =
    !running || running === 1
      ? "An action is running"
      : `${running} actions are running`;
  return `${what}. Stopping ends it too. Or stop the reply and let it finish: its result is kept and goes with your next message.`;
}

/** The "newWindow" question: which chats stop, and why */
function newWindowDetail(background: number, work: RunningWork | undefined) {
  const others = `${background} other ${background === 1 ? "chat" : "chats"}`;
  const which = work ? `This chat and ${others}` : others;
  const one = background === 1 && !work;
  return `The new window takes over from this panel, so nothing goes on here. ${which} ${one ? "is" : "are"} working, waiting for you or paused, and will stop. What was done so far is kept in History, and Resume carries on when you open a chat again.`;
}

function detailFor(
  action: InterruptAction,
  work: RunningWork | undefined,
  background: number,
  chooseLeave?: boolean,
) {
  if (action === "newWindow") return newWindowDetail(background, work);
  if (action === "stopRunning") return runningToolDetail(work?.running);
  if (action === "stop") {
    return "What it wrote so far is kept, and so is your unsent message. Resume carries on from there.";
  }
  if (chooseLeave) {
    return `${describeRunningWork(work)} Keep running lets it go on in the background. Pause lets the reply or action that is running finish, then waits for Resume. Stop ends it now, and Resume carries on when you open it again. Your unsent message is kept.`;
  }
  return `${describeRunningWork(work)} Stopping keeps this chat in History with what it did so far, and Resume carries on when you open it again. Your unsent message is kept.`;
}

/**
 * The question asked before a key or a session switch stops running work
 * (thunks/interruptConfirm). Enter (or the first button) stops, Esc (or the
 * second) keeps going. Focus moves into it, so Enter cannot send the input,
 * and goes back where it was when it closes. With `chooseLeave` (the setting is
 * to ask at each switch) the first button, and Enter, keep the work running,
 * Pause and Stop are between, and Esc stays. It closes as "keep going" when
 * the work ends meanwhile, another chat is shown or the page that shows it goes
 * away.
 *
 * Rendered by the chat above its input, and by the layout on other pages
 * (`floating`), so one is always mounted to answer.
 */
export function InterruptConfirm({ floating }: { floating?: boolean }) {
  const request = useAppSelector((s) => s.ui.interruptConfirm);
  if (!request) return null;
  return (
    <InterruptConfirmPrompt
      key={request.id}
      request={request}
      floating={floating}
    />
  );
}

function InterruptConfirmPrompt({
  request,
  floating,
}: {
  request: InterruptConfirmRequest;
  floating?: boolean;
}) {
  const dispatch = useAppDispatch();
  const { id, action, chooseLeave } = request;
  const copy = {
    ...COPY[action],
    hint: `Enter to ${COPY[action].verb} · Esc to keep going`,
    ...(chooseLeave && {
      ...LEAVE_COPY,
      title: LEAVE_TITLE[action] ?? COPY[action].title,
    }),
  };
  const work = useAppSelector(selectRunningWork);
  const background = useAppSelector((s) =>
    action === "newWindow" ? selectBackgroundWork(s).length : 0,
  );
  const stillNeeded = useAppSelector(
    (s) =>
      s.session.id === request.sessionId &&
      (action === "newWindow"
        ? selectBackgroundWork(s).length > 0
        : isInterruptStillNeeded(s, action)),
  );
  const ref = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const openedAt = useRef(Date.now());
  const titleId = useId();
  const detailId = useId();

  const answer = useCallback(
    (confirmed: boolean, leaveRunning?: boolean, leave?: LeaveAnswer) => {
      void dispatch(
        answerInterruptConfirm({
          id,
          confirmed,
          ...(leaveRunning && { leaveRunning }),
          ...(confirmed && chooseLeave && { leave: leave ?? "keep" }),
        }),
      );
    },
    [dispatch, id, chooseLeave],
  );

  // Focus comes in, and goes back to where it was (the input, mostly). A
  // question whose page went away closes as "keep going"; checked a tick
  // later, so a remount (StrictMode, a re-render of the page) keeps it.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    mounted.set(id, (mounted.get(id) ?? 0) + 1);
    ref.current?.focus();
    return () => {
      mounted.set(id, (mounted.get(id) ?? 1) - 1);
      setTimeout(() => {
        if (!mounted.get(id)) {
          mounted.delete(id);
          answer(false);
        }
      }, 0);
      if (previous?.isConnected) previous.focus();
    };
  }, [answer, id]);

  // The reply ended (or the work did) while the question was open, or it is
  // about a chat that is no longer the one on screen
  useEffect(() => {
    if (!stillNeeded) answer(false);
  }, [stillNeeded, answer]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        answer(false);
        return;
      }
      if (event.key !== "Enter") return;
      // Enter answers only from inside the question: in the input it sends
      const inside = !!ref.current?.contains(document.activeElement);
      if (!inside) return;
      // The Keep button's own Enter clicks it
      const focused = document.activeElement;
      if (focused === keepRef.current) return;
      const tooSoon = Date.now() - openedAt.current < INTERRUPT_CONFIRM_ARM_MS;
      const modified =
        event.shiftKey || event.ctrlKey || event.altKey || event.metaKey;
      const ignored = event.repeat || tooSoon || modified;
      // So does that of the other answers (Pause, Stop): the first one is not
      // given for them
      const isOther =
        focused instanceof HTMLButtonElement && focused !== confirmRef.current;
      if (isOther && !ignored) return;
      event.preventDefault();
      event.stopPropagation();
      if (!ignored) answer(true);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [answer]);

  const placement = floating
    ? "fixed inset-x-2 bottom-2 z-50 shadow-lg"
    : "mx-1 mb-1";

  return (
    <div
      ref={ref}
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={detailId}
      tabIndex={-1}
      data-testid="interrupt-confirm"
      data-action={action}
      className={`${placement} rounded border border-solid border-warning bg-editor px-2 py-1.5 text-xs outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-border`}
    >
      <div id={titleId} className="font-semibold text-foreground">
        {copy.title}
      </div>
      <div id={detailId} className="mt-0.5 text-description">
        {detailFor(action, work, background, chooseLeave)}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <button
          ref={confirmRef}
          type="button"
          data-testid="interrupt-confirm-yes"
          aria-keyshortcuts="Enter"
          onClick={() => answer(true)}
          className="min-h-6 cursor-pointer rounded border border-solid border-warning bg-transparent px-2 text-xs text-foreground hover:brightness-125"
        >
          {copy.confirm}
        </button>
        {chooseLeave &&
          (["pause", "stop"] as const).map((leave) => (
            <button
              key={leave}
              type="button"
              data-testid={`interrupt-confirm-${leave}`}
              onClick={() => answer(true, false, leave)}
              className="min-h-6 cursor-pointer rounded border border-solid border-border bg-transparent px-2 text-xs text-foreground hover:brightness-125"
            >
              {leave === "pause" ? "Pause" : "Stop"}
            </button>
          ))}
        {action === "stopRunning" && (
          <button
            type="button"
            data-testid="interrupt-confirm-leave"
            onClick={() => answer(true, true)}
            className="min-h-6 cursor-pointer rounded border border-solid border-border bg-transparent px-2 text-xs text-foreground hover:brightness-125"
          >
            Stop reply, let it finish
          </button>
        )}
        <button
          ref={keepRef}
          type="button"
          data-testid="interrupt-confirm-keep"
          aria-keyshortcuts="Escape"
          onClick={() => answer(false)}
          className="min-h-6 cursor-pointer rounded border border-solid border-border bg-transparent px-2 text-xs text-foreground hover:brightness-125"
        >
          {copy.keep}
        </button>
        <span className="text-description" aria-hidden="true">
          {copy.hint}
        </span>
      </div>
    </div>
  );
}
