import type { ErrorWebviewMessage } from "core/protocol/util";

/**
 * How long the panel waits for the extension to answer a one-shot request
 * before it gives up and returns an error result, so a silent extension host
 * ends a call with a message and not with a hang.
 *
 * Only calls known to be quick have a deadline. Requests that run a tool, wait
 * for a sign-in or load a model can take as long as the work does, so they
 * have none.
 */
export const SHORT_REQUEST_DEADLINE_MS = 60_000;

const SHORT_REQUEST_TYPES = new Set([
  "config/getSerializedProfileInfo",
  "getIdeSettings",
  // JetBrains sends no reply when git cannot be started
  "getGitRootPath",
]);

export function defaultRequestDeadlineMs(
  messageType: string,
): number | undefined {
  if (messageType === "history/share") return undefined;
  // A long session's save or load can take longer than a minute: the Ghidra
  // chat is tens of megabytes. Compaction waits on that save before it
  // summarises, and a 60 s cutoff made the summary look unbuildable.
  if (
    messageType === "history/save" ||
    messageType === "history/saveDelta" ||
    messageType === "history/load"
  ) {
    return undefined;
  }
  if (messageType.startsWith("history/")) return SHORT_REQUEST_DEADLINE_MS;
  return SHORT_REQUEST_TYPES.has(messageType)
    ? SHORT_REQUEST_DEADLINE_MS
    : undefined;
}

export function noReplyError(
  messageType: string,
  deadlineMs: number,
): ErrorWebviewMessage {
  const seconds = Math.round(deadlineMs / 1000);
  return {
    status: "error",
    done: true,
    error: `No reply to "${messageType}" from the extension after ${seconds} s.`,
  };
}

/**
 * Wait for one reply. `listen` registers the reply handler and returns a
 * function that removes it; the deadline, when there is one, removes it too
 * and resolves with the error result.
 */
export function awaitReply<T>(
  listen: (resolve: (value: T) => void) => () => void,
  messageType: string,
  deadlineMs: number | undefined,
): Promise<T | ErrorWebviewMessage> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopListening = listen((value) => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(value);
    });
    if (deadlineMs !== undefined) {
      timer = setTimeout(() => {
        stopListening();
        resolve(noReplyError(messageType, deadlineMs));
      }, deadlineMs);
    }
  });
}
