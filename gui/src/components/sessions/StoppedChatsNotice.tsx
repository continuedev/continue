import { useEffect, useRef, useState } from "react";
import { PROMPT_SELECTOR, useShowSession } from "../../hooks/useShowSession";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import {
  RESUMABLE,
  type Doing,
  type StoppedChat,
} from "../../redux/sessions/backgroundRecord";
import {
  resumeStoppedChat,
  selectStoppedChats,
  type ResumeOutcome,
} from "../../redux/sessions/restore";
import { dropStoppedChats } from "../../redux/sessions/runtimesSlice";
import { announce } from "../a11y/announcer";
import { TARGETS } from "../a11y/waitingTargets";
import { NoticeAction } from "../mainInput/NoticeBar";

const WHEN = " when the window reloaded or closed";

/** What each chat was doing, after its title, and what holds of it now */
const WAS: Record<Doing, [was: string, now?: string]> = {
  working: ["was working"],
  queued: ["was waiting its turn to ask the model"],
  paused: ["was paused"],
  approval: ["was waiting for your approval"],
  plan: ["had a plan for you to look at", "The plan is in the chat."],
  loop: [
    "had a loop under way",
    "The loop does not run now. It goes on from the chat.",
  ],
  hold: [
    "had a message waiting for your choice about compaction",
    "The message was not sent and is not kept.",
  ],
  messages: [
    "had queued messages",
    "They were not sent and are held in the chat.",
  ],
  unsaved: [
    "was cut off",
    "Its last turn was not saved, so it cannot be resumed. The chat holds what came before it.",
  ],
};
const HELD_MESSAGES =
  "Its queued messages stay held until you send them from the chat.";

/** `when` follows what the chat was doing; a list says it once, in its heading */
export function stoppedChatText(
  { title, doing, heldMessages }: StoppedChat,
  when = "",
): string {
  const [was, now] = WAS[doing];
  return [`“${title}” ${was}${when}.`, now, heldMessages && HELD_MESSAGES]
    .filter(Boolean)
    .join(" ");
}

/** Why a chat was not resumed, for the outcomes that need saying */
function problemText(title: string, outcome: ResumeOutcome) {
  switch (outcome) {
    case "open-elsewhere":
      return `“${title}” is open in another window or terminal, so it was not resumed here.`;
    case "gone":
      return `“${title}” was not resumed: it was deleted, archived or finished in the meantime.`;
    case "unreadable":
      return `“${title}” was not resumed, because the chat could not be read.`;
    default:
      return undefined;
  }
}

/** The chats a screen reader was told about, kept while the page is left */
let announced = "";

/**
 * Says once, after a reload, which chats ended with the page that ran them, and
 * lets the person carry each one on. Nothing starts until they choose.
 */
export function StoppedChatsNotice() {
  const dispatch = useAppDispatch();
  const chats = useAppSelector(selectStoppedChats);
  const showSession = useShowSession();
  const [problems, setProblems] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  // A button that goes takes the keyboard's place with it
  const hadFocus = useRef(false);

  const one = chats.length === 1 ? chats[0] : undefined;
  const heading = one
    ? stoppedChatText(one, WHEN)
    : `${chats.length} chats in the background had something under way${WHEN}.`;
  const ids = chats.map((chat) => chat.id).join(" ");

  useEffect(() => {
    if (!ids) return;
    // Fewer than before is the person's own doing
    const isNew = ids.split(" ").some((id) => !announced.includes(id));
    announced = ids;
    if (isNew) announce(heading);
  }, [ids, heading]);

  useEffect(() => {
    if (!hadFocus.current) return;
    if (document.activeElement && document.activeElement !== document.body) {
      return;
    }
    hadFocus.current = false;
    const next =
      box.current?.querySelector<HTMLElement>("button") ??
      document.querySelector<HTMLElement>(PROMPT_SELECTOR);
    next?.focus();
  }, [chats, problems]);

  if (chats.length === 0 && problems.length === 0) return null;

  const resume = async (which: StoppedChat[]) => {
    hadFocus.current = !!box.current?.contains(document.activeElement);
    setProblems([]);
    const resumed: string[] = [];
    // The rows change in place, which a screen reader does not notice
    const changed: string[] = [];
    for (const chat of which) {
      const { id, title } = chat;
      const outcome = await dispatch(resumeStoppedChat(id));
      const problem = problemText(title, outcome);
      if (problem) setProblems((all) => [...all, problem]);
      if (outcome === "resumed") resumed.push(title);
      if (outcome === "unsaved" || outcome === "loop") {
        changed.push(stoppedChatText({ ...chat, doing: outcome }, WHEN));
      }
    }
    const goesOn =
      resumed.length > 1
        ? `${resumed.length} chats go on in the background.`
        : resumed.map((title) => `“${title}” goes on in the background.`)[0];
    announce([goesOn, ...changed].filter(Boolean).join(" "));
  };
  const resumable = chats.filter((chat) => RESUMABLE.has(chat.doing));

  const actions = (chat: StoppedChat) => (
    <>
      {RESUMABLE.has(chat.doing) && (
        <NoticeAction
          testId="stopped-chat-resume"
          label={`Resume “${chat.title}”`}
          title="Carries on in the background. The chat on screen stays"
          onClick={() => void resume([chat])}
        >
          Resume
        </NoticeAction>
      )}
      <NoticeAction
        testId="stopped-chat-open"
        label={`Open “${chat.title}”`}
        title="Shows this chat. Nothing in it starts"
        onClick={() =>
          void showSession(
            chat.id,
            chat.doing === "approval" || chat.doing === "plan"
              ? TARGETS[chat.doing]
              : undefined,
          )
        }
      >
        Open
      </NoticeAction>
    </>
  );

  return (
    <div
      ref={box}
      role="region"
      aria-label="Chats that were stopped"
      data-testid="stopped-chats"
      className="mx-1 mb-1 rounded border border-solid border-border py-0.5 pl-2 text-xs text-description"
    >
      {problems.map((problem) => (
        <div key={problem} role="alert" className="py-0.5 break-words">
          {problem}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-1">
        {chats.length > 0 && (
          <span className="min-w-0 break-words">{heading}</span>
        )}
        {one && actions(one)}
        {resumable.length > 1 && (
          <NoticeAction
            testId="stopped-chats-resume-all"
            label={`Resume all ${resumable.length} chats`}
            onClick={() => void resume(resumable)}
          >
            Resume all
          </NoticeAction>
        )}
        <button
          type="button"
          data-testid="stopped-chats-dismiss"
          title="The chats stay in History"
          onClick={() => {
            setProblems([]);
            dispatch(dropStoppedChats(chats.map((chat) => chat.id)));
            document.querySelector<HTMLElement>(PROMPT_SELECTOR)?.focus();
          }}
          className="ml-auto min-h-6 cursor-pointer border-none bg-transparent px-2 text-xs text-description hover:text-foreground"
        >
          Dismiss
        </button>
      </div>
      {!one && chats.length > 0 && (
        <ul className="thin-scrollbar m-0 max-h-28 list-none overflow-y-auto p-0">
          {chats.map((chat) => (
            <li key={chat.id} className="flex flex-wrap items-center gap-x-1">
              <span className="min-w-0 break-words">
                {stoppedChatText(chat)}
              </span>
              {actions(chat)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
