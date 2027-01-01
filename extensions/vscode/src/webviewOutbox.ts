/**
 * Messages for the chat that its page cannot take yet.
 *
 * A webview exists as soon as the editor creates it, but what is posted to it
 * before the page has registered its listeners is gone. The page says
 * `gui/ready` once per load; until then the messages wait here, in the order
 * sent. A later message replaces an earlier one it makes pointless, and one
 * that waits too long is given up with a log line.
 */

/** How long a message waits for a panel to be created at all. */
export const NO_WEBVIEW_MS = 7_500;
/** How long it waits for a panel that exists to finish loading. */
export const NOT_READY_MS = 60_000;
export const MAX_HELD = 50;
/**
 * How many wait on one held message. A stream replaces its message faster than
 * any of them times out, so the oldest are told it was not delivered.
 */
export const MAX_WAITERS = 8;

export interface HeldMessage {
  messageType: string;
  data: any;
  messageId: string;
  /** Those waiting for the answer, the latest of replaced messages included */
  resolvers: ((value: any) => void)[];
}

interface Entry extends HeldMessage {
  key: string | undefined;
  queuedAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Messages where only the newest of a type matters. */
const LATEST_WINS = new Set([
  "addModel",
  "configUpdate",
  "focusContinueInput",
  "focusContinueInputWithNewSession",
  "focusContinueInputWithoutClear",
  "focusContinueSessionId",
  "getCurrentSessionId",
  "indexProgress",
  "jetbrains/setColors",
  "leaveForNewWindow",
  "navigateTo",
  "newSession",
  "sessionUpdate",
  "setCodeToEdit",
  "setColors",
  "setTTSActive",
  "setTheme",
  "setupApiKey",
  "setupLocalConfig",
]);

/**
 * Messages a command of the person's sends. Only for these is there something
 * to run again; the others come from the core or the editor on their own.
 */
const FROM_COMMANDS = new Set([
  "addModel",
  "addToChat",
  "focusContinueInput",
  "focusContinueInputWithNewSession",
  "focusContinueInputWithoutClear",
  "focusContinueSessionId",
  "focusEdit",
  "highlightedCode",
  "leaveForNewWindow",
  "navigateTo",
  "newSession",
  "setupApiKey",
  "setupLocalConfig",
  "userInput",
]);

/** What a message replaces when it is held: the same key, or nothing. */
function supersedeKey(messageType: string, data: any): string | undefined {
  // Entering and leaving edit mode cancel each other
  if (messageType === "focusEdit" || messageType === "exitEditMode") {
    return "edit-mode";
  }
  if (messageType === "indexing/statusUpdate") {
    return `${messageType} ${data?.id}`;
  }
  if (messageType === "toolCallPartialOutput") {
    return `${messageType} ${data?.toolCallId}`;
  }
  // Each status of an apply is a step the chat acts on; repeats of one are not
  if (messageType === "updateApplyState") {
    return `${messageType} ${data?.streamId} ${data?.toolCallId} ${data?.status}`;
  }
  return LATEST_WINS.has(messageType) ? messageType : undefined;
}

export class WebviewOutbox {
  private held: Entry[] = [];

  add(message: HeldMessage, hasWebview: boolean): void {
    const entry: Entry = {
      ...message,
      key: supersedeKey(message.messageType, message.data),
      queuedAt: Date.now(),
    };
    const replaced = entry.key
      ? this.held.findIndex((e) => e.key === entry.key)
      : -1;
    if (replaced >= 0) {
      const [old] = this.held.splice(replaced, 1);
      clearTimeout(old.timer);
      entry.resolvers.unshift(...old.resolvers);
      entry.resolvers
        .splice(0, entry.resolvers.length - MAX_WAITERS)
        .forEach((resolve) => resolve(undefined));
    }
    this.held.push(entry);
    this.arm(entry, hasWebview ? NOT_READY_MS : NO_WEBVIEW_MS);
    if (this.held.length > MAX_HELD) {
      this.drop(this.held[0], `more than ${MAX_HELD} messages were waiting`);
    }
  }

  /** A panel appeared: what waited for one now waits for it to load. */
  webviewAttached(): void {
    for (const entry of this.held) {
      this.arm(entry, NOT_READY_MS);
    }
  }

  /** Hands every held message, oldest first, to `deliver`. */
  flush(deliver: (message: HeldMessage) => void): void {
    const held = this.held;
    this.held = [];
    for (const entry of held) {
      clearTimeout(entry.timer);
      console.log(
        `Delivering "${entry.messageType}" to the chat, held ${Date.now() - entry.queuedAt} ms while it loaded`,
      );
      deliver(entry);
    }
  }

  private arm(entry: Entry, ms: number): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () =>
        this.drop(entry, `the chat was not ready within ${ms / 1000} seconds`),
      ms,
    );
  }

  private drop(entry: Entry, why: string): void {
    const index = this.held.indexOf(entry);
    if (index < 0) return;
    this.held.splice(index, 1);
    clearTimeout(entry.timer);
    const line = `"${entry.messageType}" was not delivered to the chat: ${why}.`;
    if (FROM_COMMANDS.has(entry.messageType)) {
      console.warn(
        `${line} Open the Continuous view and run the command once it shows.`,
      );
    } else {
      console.log(line);
    }
    // Core's clock for a server's question starts only if it was delivered
    const answer =
      entry.messageType === "mcp/elicit" ? "undelivered" : undefined;
    entry.resolvers.forEach((resolve) => resolve(answer));
  }
}
