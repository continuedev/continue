/**
 * "The person is wanted" notifications in the editor (ROADMAP UX62, GAP9 and
 * the notification part of UJ26), behind `ui.notifyWhenWaiting`.
 *
 * Whoever knows about an event sends an `attention/notify` message to the IDE
 * (the chat panel today; core may send it too), after checking the setting.
 * The editor host owns the clock and the rules, because it alone knows whether
 * the chat panel is visible and its window focused:
 * `extensions/vscode/src/util/hostNotifications.ts` and the JetBrains
 * `AttentionRules.kt`. A new event kind needs a text here and there.
 */

/** A `waiting` item notifies only after this long with the person away. */
export const ATTENTION_WAIT_MS = 30_000;

export type AttentionKind =
  | "approval"
  | "question"
  | "plan"
  | "loop-waiting"
  | "turn-ended"
  | "loop-stopped";

/** What an approval is for, as a fixed category: never a name or a command. */
export type AttentionAction = "command" | "edit" | "tool";

export interface AttentionEvent {
  kind: AttentionKind;
  /**
   * `waiting`: an item started waiting on the person. `over`: it no longer
   * does (answered or withdrawn). `done`: something ended; notified at once.
   */
  state: "waiting" | "over" | "done";
  sessionId: string;
  /** Tells apart two items of one kind: a tool call id, a request id. */
  id?: string;
  action?: AttentionAction;
  /**
   * The chat's title, already cut short, when it is not the one on screen: the
   * person has to know which chat is meant. Until it has one, the start of the
   * person's first message. A repeated `waiting` with another
   * title only renames the item.
   */
  title?: string;
  /**
   * `waiting` only: the panel is hidden and asks for the notification now, not
   * after the wait (`ui.notifyOnApproval`, for a chat that is not on screen).
   */
  atOnce?: boolean;
}

/** A chat's title as a notice shows it: one line, cut to 40 characters */
export function shortChatTitle(title: string): string {
  const line = title.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  const chars = [...line];
  if (chars.length === 0) return "Untitled chat";
  return chars.length <= 40
    ? line
    : `${chars.slice(0, 39).join("").trimEnd()}…`;
}

/**
 * Sent by a chat panel as it starts, before anything it reports. The host
 * forgets what it held: whoever reported it was reloaded or replaced and can
 * no longer say it is over. What still waits is reported again.
 */
export interface AttentionReset {
  state: "reset";
}

export type AttentionMessage = AttentionEvent | AttentionReset;

const APPROVAL_OF: Record<AttentionAction, string> = {
  command: "a terminal command",
  edit: "a file edit",
  tool: "an action",
};

/**
 * The notification's words, chosen from fixed strings by the event's kind and
 * category. The only thing from a chat that can reach them is the title of one
 * that is not on screen. Undefined for a kind this version does not know.
 */
export function attentionText(event: AttentionEvent): string | undefined {
  const who = event.title ? `The chat “${event.title}”` : "Continuous";
  const loop = event.title
    ? `The loop in the chat “${event.title}”`
    : "The Continuous loop";
  switch (event.kind) {
    case "approval":
      return `${who} is waiting for your approval of ${
        APPROVAL_OF[event.action ?? "tool"] ?? APPROVAL_OF.tool
      }.`;
    case "question":
      return `${who} is waiting for your answer to a question.`;
    case "plan":
      return `${who} has a plan for you to look at.`;
    case "loop-waiting":
      return `${loop} is waiting for you.`;
    case "turn-ended":
      return `${who} has finished its turn.`;
    case "loop-stopped":
      return `${loop} has stopped.`;
    default:
      return undefined;
  }
}
