import type { IIdeMessenger } from "../context/IdeMessenger";

/** Posts that abort every in-flight core request. Missing messenger is a no-op. */
export type AbortAllPoster = Pick<IIdeMessenger, "post"> | null | undefined;

/**
 * Stops leftover streamChat / summarize / compact / prewarm in core.
 * After a same-webview reload the new page has no old message ids, so a
 * per-id abort cannot find them.
 */
export function postAbortAll(messenger: AbortAllPoster): void {
  messenger?.post("abortAll", undefined);
}

/**
 * On pagehide, and on beforeunload in case pagehide does not run in this
 * webview, abort in-flight core work before the next page boots. Returns
 * the unsubscribe. Does not abort on React unmount: that is a remount, not
 * a reload.
 */
export function listenForPageHideAbort(
  messenger: AbortAllPoster,
  target: Window = window,
): () => void {
  const abort = () => postAbortAll(messenger);
  target.addEventListener("pagehide", abort);
  target.addEventListener("beforeunload", abort);
  return () => {
    target.removeEventListener("pagehide", abort);
    target.removeEventListener("beforeunload", abort);
  };
}
