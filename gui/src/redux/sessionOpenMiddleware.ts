import type { Middleware } from "@reduxjs/toolkit";
import type { IIdeMessenger } from "../context/IdeMessenger";
import { pendingSavesSettled } from "./util/pendingSaves";
import { savesSettled } from "./util/sessionDelta";

interface Live {
  id: string;
  history: readonly unknown[];
}

/** The sessions live in this window: the shown one, then the parked ones */
function liveSessions(state: unknown): Map<string, Live> {
  const s = state as
    | { session?: Live; runtimes?: { parked?: Record<string, Live> } }
    | undefined;
  const live = new Map<string, Live>();
  if (s?.session?.id) live.set(s.session.id, s.session);
  for (const [id, runtime] of Object.entries(s?.runtimes?.parked ?? {})) {
    live.set(id, runtime);
  }
  return live;
}

/**
 * Tells core which sessions this window holds (history/open, history/close),
 * so a cleanup or a trash in another window leaves it alone however long ago
 * it was saved, and takes it up again once the window has moved on.
 *
 * One place for every path: a session is opened when it is live in this
 * window (shown, or parked and running behind the shown one) and has
 * messages (a session without any is never saved, so core never hears of
 * it), and closed when it leaves the window: another id replaces it on
 * screen (a load, a new session, a fork, an edit, the tab bar, an error
 * page), or its parked runtime is closed. A switch that parks it keeps it
 * open. The close waits until the left session's last save has settled, and
 * is dropped when that session is live again in the meantime.
 */
export function sessionOpenMiddleware(ideMessenger: IIdeMessenger): Middleware {
  return (api) => (next) => {
    /** Sessions this window has told core are open */
    const opened = new Set<string>();
    /** Sessions whose close is waiting for their save */
    const closing = new Set<string>();

    // A webview that reloads inside a core process that already ran one: what
    // the old webview opened stays open in core, and this one's `opened` set
    // starts empty. Ask core to drop them; the shown session is opened again
    // by the first action that finds it with messages.
    void Promise.resolve(
      ideMessenger.request("history/closeOthers", { keep: [] }),
    ).catch(() => {
      // they age out with the process
    });

    const closeWhenSaved = async (id: string) => {
      if (closing.has(id)) return;
      closing.add(id);
      try {
        await pendingSavesSettled(id);
        await savesSettled();
      } catch {
        // closed all the same
      }
      closing.delete(id);
      // Live again while it waited (shown, or parked): still open
      if (liveSessions(api.getState()).has(id) || !opened.has(id)) return;
      opened.delete(id);
      void Promise.resolve(ideMessenger.request("history/close", { id })).catch(
        () => {
          // the lease ages out by itself
        },
      );
    };

    return (action) => {
      const result = next(action);
      const live = liveSessions(api.getState());
      for (const id of opened) {
        if (!live.has(id)) void closeWhenSaved(id);
      }
      for (const [id, runtime] of live) {
        if (runtime.history.length === 0 || opened.has(id)) continue;
        opened.add(id);
        void Promise.resolve(
          ideMessenger.request("history/open", { id }),
        ).catch(() => {
          // the implicit mark of its next save still applies
        });
      }
      return result;
    };
  };
}
