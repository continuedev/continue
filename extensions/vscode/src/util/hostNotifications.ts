import {
  ATTENTION_WAIT_MS,
  attentionText,
  type AttentionEvent,
  type AttentionMessage,
} from "core/util/attention";
import * as vscode from "vscode";

/**
 * The editor side of `ui.notifyWhenWaiting` (core/util/attention.ts). The
 * sender says what is waiting or has ended; this decides whether the person is
 * away, keeps the 30 s clock and raises the notification. The clock is here and
 * not in the chat panel: only the host knows about window focus, and a hidden
 * panel's timers are throttled.
 *
 * Away is: the chat not visible, or the window not focused. A waiting item
 * notifies after 30 s of being away, once; coming back starts the 30 s again.
 * An item the panel marks `atOnce` does not wait: the panel knows it is hidden.
 */
export interface HostNotificationHost {
  isChatVisible: () => boolean;
  /** "Show" was chosen: bring up the chat at what the event is about. */
  reveal: (event: AttentionEvent) => void;
}

/** An ended turn or loop repeated within this time is dropped. */
const REPEAT_WINDOW_MS = 10_000;

interface Item {
  event: AttentionEvent;
  timer?: ReturnType<typeof setTimeout>;
  notified: boolean;
}

const SHOW = "Show";

class HostNotifications {
  private readonly items = new Map<string, Item>();
  private readonly lastDone = new Map<string, number>();

  constructor(private readonly host: HostNotificationHost) {}

  notify(event: AttentionMessage): void {
    if (event.state === "reset") {
      this.clear();
      return;
    }
    const key = `${event.sessionId}:${event.kind}:${event.id ?? ""}`;
    if (event.state === "over") {
      clearTimeout(this.items.get(key)?.timer);
      this.items.delete(key);
      return;
    }
    if (event.state === "waiting") {
      const held = this.items.get(key);
      if (held) {
        // Its chat went on or off the screen: the text says which chat
        held.event = event;
        return;
      }
      const item: Item = { event, notified: event.atOnce === true };
      this.items.set(key, item);
      if (item.notified) this.show(event);
      else if (this.isAway()) this.arm(item);
      return;
    }
    if (!this.isAway()) return;
    const last = this.lastDone.get(key);
    if (last !== undefined && Date.now() - last < REPEAT_WINDOW_MS) return;
    this.lastDone.set(key, Date.now());
    this.show(event);
  }

  presenceChanged(): void {
    const away = this.isAway();
    for (const item of this.items.values()) {
      if (away) {
        this.arm(item);
      } else {
        clearTimeout(item.timer);
        item.timer = undefined;
      }
    }
  }

  clear(): void {
    for (const item of this.items.values()) clearTimeout(item.timer);
    this.items.clear();
  }

  private isAway(): boolean {
    return !vscode.window.state.focused || !this.host.isChatVisible();
  }

  private arm(item: Item): void {
    if (item.notified || item.timer !== undefined) return;
    item.timer = setTimeout(() => {
      item.timer = undefined;
      // A visibility change nobody reported: look again before speaking
      if (!this.isAway()) return;
      item.notified = true;
      this.show(item.event);
    }, ATTENTION_WAIT_MS);
  }

  private show(event: AttentionEvent): void {
    const text = attentionText(event);
    if (!text) return;
    void vscode.window.showInformationMessage(text, SHOW).then((choice) => {
      if (choice === SHOW) this.host.reveal(event);
    });
  }
}

let current: HostNotifications | undefined;

/** Called once at activation. */
export function registerHostNotifications(host: HostNotificationHost): {
  dispose(): void;
} {
  current?.clear();
  const notifications = new HostNotifications(host);
  current = notifications;
  const focus = vscode.window.onDidChangeWindowState(() =>
    notifications.presenceChanged(),
  );
  return {
    dispose: () => {
      focus.dispose();
      notifications.clear();
    },
  };
}

/** The one way in: something started or stopped waiting, or ended. */
export function notifyPerson(event: AttentionMessage): void {
  current?.notify(event);
}

/** The chat panel was shown or hidden. */
export function presenceChanged(): void {
  current?.presenceChanged();
}

/** A chat panel was closed: what it reported is no longer known. */
export function clearAttention(): void {
  current?.clear();
}
