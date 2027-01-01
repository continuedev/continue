import type { ChatHistoryItem } from "core/index.js";

import { services } from "../../services/index.js";
import { logger } from "../../util/logger.js";

import { RemoteServerState } from "./useChat.types.js";

/**
 * Request options for `cn serve`. When `CONTINUOUS_SERVE_TOKEN` is set, the
 * remote TUI sends it as a bearer token. With no token, the options are unchanged.
 */
export function remoteRequestInit(init?: RequestInit): RequestInit | undefined {
  const token = process.env.CONTINUOUS_SERVE_TOKEN?.trim();
  if (!token) return init;
  return {
    ...init,
    headers: {
      ...headersRecord(init?.headers),
      Authorization: `Bearer ${token}`,
    },
  };
}

export function remoteFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const authed = remoteRequestInit(init);
  return authed === undefined ? fetch(url) : fetch(url, authed);
}

function headersRecord(
  headers: RequestInit["headers"],
): Record<string, string> {
  if (!headers) return {};
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  if (headers instanceof Headers) {
    const record: Record<string, string> = {};
    headers.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  return { ...headers };
}

function historiesEqual(a: ChatHistoryItem[], b: ChatHistoryItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return false;
  }
  return true;
}

/**
 * Poll remote server for state updates
 */
async function pollRemoteServerState(
  remoteUrl: string,
): Promise<RemoteServerState | null> {
  try {
    const response = await remoteFetch(`${remoteUrl}/state`);
    if (!response.ok) {
      throw new Error(`Failed to fetch state: ${response.statusText}`);
    }
    return await response.json();
  } catch (error) {
    logger.error("Failed to poll server state:", error);
    return null;
  }
}

interface SetupRemotePollingOptions {
  remoteUrl: string;
  setIsWaitingForResponse: React.Dispatch<React.SetStateAction<boolean>>;
  responseStartTime: number | null;
  setResponseStartTime: React.Dispatch<React.SetStateAction<number | null>>;
}

/**
 * Setup remote mode polling
 */
export function setupRemotePolling({
  remoteUrl,
  setIsWaitingForResponse,
  responseStartTime,
  setResponseStartTime,
}: SetupRemotePollingOptions): () => void {
  let pollInterval: NodeJS.Timeout | null = null;
  let isPolling = false;
  let isMounted = true;

  const pollServerState = async () => {
    if (!isMounted || isPolling) return;
    isPolling = true;

    try {
      const state = await pollRemoteServerState(remoteUrl);
      if (state && isMounted) {
        updateStateFromRemote({
          state,
          setIsWaitingForResponse,
          responseStartTime,
          setResponseStartTime,
        });
      }
    } finally {
      isPolling = false;
    }
  };

  // Start polling immediately
  pollServerState();

  // Set up interval for continuous polling
  pollInterval = setInterval(pollServerState, 500);

  return () => {
    isMounted = false;
    if (pollInterval !== null) {
      clearInterval(pollInterval);
    }
  };
}

interface UpdateStateFromRemoteOptions {
  state: RemoteServerState;
  setIsWaitingForResponse: React.Dispatch<React.SetStateAction<boolean>>;
  responseStartTime: number | null;
  setResponseStartTime: React.Dispatch<React.SetStateAction<number | null>>;
}

/**
 * Update local state from remote server state
 */
function updateStateFromRemote({
  state,
  setIsWaitingForResponse,
  responseStartTime,
  setResponseStartTime,
}: UpdateStateFromRemoteOptions): void {
  // Update chat history from server - now using session.history directly
  if (state.session && state.session.history) {
    const newHistory = state.session.history as ChatHistoryItem[];
    // Let ChatHistoryService own the history and emit updates to UI
    if (!services.chatHistory.isRemoteMode()) {
      services.chatHistory.setRemoteMode(true);
    }
    // Avoid redundant updates: only set when history actually changed
    try {
      const current = services.chatHistory.getHistory();
      const changed = !historiesEqual(current, newHistory);
      if (changed) services.chatHistory.setHistory(newHistory);
    } catch {
      // As a fallback, attempt to set history (service may handle no-op)
      services.chatHistory.setHistory(newHistory);
    }
  }

  // Update processing state
  setIsWaitingForResponse(state.isProcessing || false);
  if (state.isProcessing && !responseStartTime) {
    setResponseStartTime(Date.now());
  } else if (!state.isProcessing && responseStartTime) {
    setResponseStartTime(null);
  }
}

/**
 * Handle /exit command in remote mode
 */
export async function handleRemoteExit(
  remoteUrl: string,
  exit: () => void,
): Promise<void> {
  try {
    const response = await remoteFetch(`${remoteUrl}/exit`, { method: "POST" });

    if (response.ok) {
      try {
        services.chatHistory.addSystemMessage(
          "Remote environment is shutting down...",
        );
      } catch (err) {
        logger.error("Failed to add system message", err);
      }
      setTimeout(() => exit(), 1000);
    } else {
      const text = await response.text();
      logger.error("Remote shutdown failed:", text);
      try {
        services.chatHistory.addSystemMessage(
          "Failed to shutdown remote environment",
        );
      } catch {}
    }
  } catch (error) {
    logger.error("Failed to send exit request to remote server:", error);
    try {
      services.chatHistory.addSystemMessage(
        "Error: Failed to connect to remote server for shutdown",
      );
    } catch {}
  }
}

interface HandleRemoteMessageOptions {
  remoteUrl: string;
  messageContent: string;
}

export const REMOTE_SIDE_QUESTION_UNAVAILABLE =
  "/btw is not available on this remote server. The side question was not sent as a turn.";

/**
 * Ask `/btw` on the remote server. Does not write history. Returns the
 * answer, or an error the TUI can show.
 */
export async function handleRemoteSideQuestion({
  remoteUrl,
  question,
  signal,
}: {
  remoteUrl: string;
  question: string;
  signal?: AbortSignal;
}): Promise<{ answer?: string; error?: string }> {
  try {
    const response = await remoteFetch(`${remoteUrl}/btw`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question }),
      signal,
    });
    if (response.status === 404) {
      return { error: REMOTE_SIDE_QUESTION_UNAVAILABLE };
    }
    const body = (await response.json().catch(() => ({}))) as {
      answer?: string;
      error?: string;
    };
    if (!response.ok) {
      return {
        error: body.error || `Failed to ask /btw: ${response.statusText}`,
      };
    }
    return { answer: typeof body.answer === "string" ? body.answer : "" };
  } catch (error) {
    if (signal?.aborted) return {};
    logger.error("Failed to ask remote /btw:", error);
    return { error: "Failed to connect to remote server for /btw" };
  }
}

/**
 * Send message to remote server
 */
export async function handleRemoteMessage({
  remoteUrl,
  messageContent,
}: HandleRemoteMessageOptions): Promise<void> {
  try {
    const response = await remoteFetch(`${remoteUrl}/message`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: messageContent }),
    });

    if (!response.ok) {
      const error = await response.json();
      try {
        services.chatHistory.addSystemMessage(
          `Error: ${error.error || "Failed to send message"}`,
        );
      } catch {}
    }
    // State will be updated by polling
  } catch (error) {
    logger.error("Failed to send message to remote server:", error);
    try {
      services.chatHistory.addSystemMessage(
        "Error: Failed to connect to remote server",
      );
    } catch {}
  }
}

/**
 * Handle /diff command in remote mode
 */
export async function handleRemoteDiff(remoteUrl: string): Promise<void> {
  try {
    const response = await remoteFetch(`${remoteUrl}/diff`);
    if (!response.ok) {
      throw new Error(`Failed to fetch diff: ${response.statusText}`);
    }

    const responseData = await response.json();
    const diffContent = responseData.diff || "";

    if (!diffContent || diffContent.trim() === "") {
      try {
        services.chatHistory.addSystemMessage("No changes to display");
      } catch {}
      return;
    }

    try {
      services.chatHistory.addSystemMessage(`Diff:\n${diffContent}`);
    } catch {}
  } catch (error: any) {
    logger.error("Failed to fetch diff from remote server:", error);
    try {
      services.chatHistory.addSystemMessage(
        `Failed to fetch diff: ${error.message}`,
      );
    } catch {}
  }
}

/**
 * Handle /apply command in remote mode
 */
export async function handleRemoteApply(remoteUrl: string): Promise<void> {
  try {
    const response = await remoteFetch(`${remoteUrl}/diff`);
    if (!response.ok) {
      throw new Error(`Failed to fetch diff: ${response.statusText}`);
    }

    const responseData = await response.json();
    const diffContent = responseData.diff || "";

    if (!diffContent || diffContent.trim() === "") {
      try {
        services.chatHistory.addSystemMessage("No changes to apply");
      } catch {}
      return;
    }

    // Apply the diff using git apply
    const { execFileSync } = await import("child_process");

    try {
      execFileSync("git", ["apply"], {
        input: diffContent,
        stdio: ["pipe", "pipe", "pipe"],
      });

      try {
        services.chatHistory.addSystemMessage(
          "Successfully applied diff to local working tree",
        );
      } catch {}
    } catch (gitError: any) {
      try {
        services.chatHistory.addSystemMessage(
          `Failed to apply diff: ${gitError.message}`,
        );
      } catch {}
    }
  } catch (error: any) {
    logger.error("Failed to fetch diff from remote server:", error);
    try {
      services.chatHistory.addSystemMessage(
        `Failed to fetch diff: ${error.message}`,
      );
    } catch {}
  }
}

/**
 * Esc in remote mode: pause the server's agent run with POST /pause, the
 * endpoint built for it. (An empty POST /message used to be sent here, which
 * the server rejects with 400 because a message is required.)
 */
export async function sendRemoteInterrupt(remoteUrl: string): Promise<void> {
  try {
    await remoteFetch(`${remoteUrl}/pause`, { method: "POST" });
  } catch (error) {
    logger.error("Failed to send interrupt to remote server:", error);
  }
}
