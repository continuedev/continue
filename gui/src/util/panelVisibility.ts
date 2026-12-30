import type { ToWebviewProtocol } from "core/protocol";
import type { Message } from "core/protocol/messenger";
import { useSyncExternalStore } from "react";

/**
 * Whether the person can see the chat panel: the one source for it.
 *
 * VS Code keeps a hidden panel's page alive and hides it with CSS, so there
 * `document.visibilityState` stays "visible" behind another view or tab. The
 * extension host knows, and says so with `panelVisibility`. Until it has, and
 * where no host does (JetBrains, a browser), the page's own state counts.
 *
 * A window that loses focus is not hidden.
 */
let hostSays: boolean | undefined;
const listeners = new Set<() => void>();

export function isPanelVisible(): boolean {
  return (
    hostSays ??
    (typeof document === "undefined" || document.visibilityState !== "hidden")
  );
}

/** Calls `listener` when the answer may have changed. Returns the way out. */
export function subscribePanelVisibility(listener: () => void): () => void {
  listeners.add(listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    listeners.delete(listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

export function usePanelVisible(): boolean {
  return useSyncExternalStore(subscribePanelVisibility, isPanelVisible);
}

function setHostSays(visible: boolean | undefined) {
  hostSays = visible;
  listeners.forEach((l) => l());
}

/** For tests: as if no host had said anything. */
export function resetPanelVisibility() {
  setHostSays(undefined);
}

// Heard from the page's start, whatever is mounted: the host says it once
if (typeof window !== "undefined") {
  window.addEventListener(
    "message",
    ({
      data: message,
    }: MessageEvent<
      Message<ToWebviewProtocol["panelVisibility"][0]> | undefined
    >) => {
      if (message?.messageType !== "panelVisibility") return;
      if (typeof message.data?.visible === "boolean") {
        setHostSays(message.data.visible);
      }
    },
  );
}
