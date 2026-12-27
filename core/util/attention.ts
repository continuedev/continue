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
  "approval" | "question" | "loop-waiting" | "turn-ended" | "loop-stopped";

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
 * category, so nothing from the conversation can reach them. Undefined for a
 * kind this version does not know.
 */
export function attentionText(event: AttentionEvent): string | undefined {
  switch (event.kind) {
    case "approval":
      return `Continuous is waiting for your approval of ${
        APPROVAL_OF[event.action ?? "tool"] ?? APPROVAL_OF.tool
      }.`;
    case "question":
      return "Continuous is waiting for your answer to a question.";
    case "loop-waiting":
      return "The Continuous loop is waiting for you.";
    case "turn-ended":
      return "Continuous has finished its turn.";
    case "loop-stopped":
      return "The Continuous loop has stopped.";
    default:
      return undefined;
  }
}
