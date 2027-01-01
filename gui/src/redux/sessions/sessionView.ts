/**
 * What the tabs, the session list and the notices show of a live session, on
 * screen or not: its status, what it waits for, and what can be done to it.
 * All of it is derived from the runtime (`status.ts`).
 */
import type { BaseSessionMetadata, ChatHistoryItem } from "core";
import { shortChatTitle } from "core/util/attention";
import { NEW_SESSION_TITLE } from "core/util/constants";
import { renderChatMessage } from "core/util/messageContent";
import { queuedMessagePreview } from "../../components/mainInput/util/queuedMessages";
import type { RootState } from "../store";
import { findAllCurToolCalls } from "../util";
import { isPaused } from "./runControl";
import type { SessionRuntime } from "./runtime";
import { selectLiveRuntimeIds, selectRuntime } from "./scope";
import {
  deriveStatus,
  liveFlagsOf,
  waitOf,
  type SessionStatus,
  type SessionWait,
} from "./status";

const isPlaceholder = (title: string) => !title || title === NEW_SESSION_TITLE;

/** By message, because selectors ask again at every token of a reply */
const firstLines = new WeakMap<ChatHistoryItem, string>();

/** A message as typed, cut short: "" when there is no text in it */
function firstLineOf(item: ChatHistoryItem): string {
  let line = firstLines.get(item);
  if (line === undefined) {
    // What was typed, not the prompt a slash command made of it
    const text =
      (item.editorState && queuedMessagePreview(item.editorState)) ||
      renderChatMessage(item.message);
    line = /[^\p{Cc}\p{Cf}\s]/u.test(text) ? shortChatTitle(text) : "";
    firstLines.set(item, line);
  }
  return line;
}

/**
 * What a live session is called where several are listed or one is named. Until
 * it has a title of its own, that is the start of the person's first message.
 * For showing only: `title` stays the placeholder, which is what makes the save
 * at the end of the turn generate one.
 */
export function shownTitle({
  title,
  history,
}: Pick<SessionRuntime, "title" | "history">): string {
  if (!isPlaceholder(title)) return title;
  const first = history.find((item) => item.message.role === "user");
  return (first && firstLineOf(first)) || title;
}

/** The same for a row of the session list, whose session may not be live */
export function selectRowTitle(
  state: RootState,
  { sessionId, title }: Pick<BaseSessionMetadata, "sessionId" | "title">,
): string {
  const runtime = isPlaceholder(title)
    ? selectRuntime(state, sessionId)
    : undefined;
  return (runtime && shownTitle(runtime)) || title;
}

/** A pause that was asked for and waits for what is running has its own word */
export type ShownStatus = SessionStatus | "pausing";

/** The status of a session alive in this window, or undefined when it is not */
export function selectLiveStatus(
  state: RootState,
  sessionId: string | undefined,
): ShownStatus | undefined {
  const runtime = sessionId ? selectRuntime(state, sessionId) : undefined;
  if (!runtime) return undefined;
  const status = deriveStatus(runtime, liveFlagsOf(runtime));
  return status === "working" &&
    runtime.run?.pauseRequested &&
    runtime.run.pausedAt === undefined
    ? "pausing"
    : status;
}

/**
 * How many chats are before this one in the line it waits in for its next
 * model request (`slots.ts`); undefined when it does not wait in one.
 */
export function selectQueuedAhead(
  state: RootState,
  sessionId: string | undefined,
): number | undefined {
  const runOf = (id: string) => selectRuntime(state, id)?.run;
  const own = sessionId ? runOf(sessionId) : undefined;
  const since = own?.waitingForSlotSince;
  if (since === undefined) return undefined;
  return selectLiveRuntimeIds(state).filter((id) => {
    const run = runOf(id);
    return (
      run?.waitingForSlotSince !== undefined &&
      run.waitingForSlotSince < since &&
      run.waitingForServer === own?.waitingForServer
    );
  }).length;
}

export interface SessionControls {
  pause: boolean;
  resume: boolean;
  stop: boolean;
}

/** Which of Pause, Resume and Stop would do something in a live session */
export function selectSessionControls(
  state: RootState,
  sessionId: string,
): SessionControls {
  const runtime = selectRuntime(state, sessionId);
  if (!runtime) return { pause: false, resume: false, stop: false };
  const paused = isPaused(runtime);
  const status = deriveStatus(runtime, liveFlagsOf(runtime));
  const wait = waitOf(runtime)?.kind;
  // A plan or a held message is the end of a turn: nothing would go on
  const active =
    status === "working" ||
    status === "queued" ||
    (status === "needs-you" && wait !== "plan" && wait !== "hold");
  return { pause: active && !paused, resume: paused, stop: active || paused };
}

/**
 * What a session that is not on screen wants the person for, when it is worth
 * a notice. Not yet, while a reply streams: its calls are still being checked.
 * And not for a call that runs by itself when its countdown ends.
 */
export function noticeOf(runtime: SessionRuntime): SessionWait | undefined {
  const wait = waitOf(runtime);
  if (wait?.kind !== "approval") return wait;
  if (runtime.isStreaming) return undefined;
  const paused = isPaused(runtime);
  const call = findAllCurToolCalls(runtime.history).find(
    (c) =>
      c.status === "generated" &&
      (paused ||
        !c.askTimer ||
        c.askTimer.kept ||
        c.askTimer.proposed !== "allow"),
  );
  return call && { kind: "approval", id: call.toolCallId };
}

export interface HiddenWait extends SessionWait {
  sessionId: string;
  title: string;
}

/** The sessions not on screen that wait for the person */
export function selectHiddenWaits(state: RootState): HiddenWait[] {
  return Object.values(state.runtimes.parked).flatMap((runtime) => {
    const wait = noticeOf(runtime);
    return wait
      ? [
          {
            ...wait,
            sessionId: runtime.id,
            title: shortChatTitle(shownTitle(runtime)),
          },
        ]
      : [];
  });
}
