import { ContextItem, ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { useContext, useEffect, useState } from "react";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppSelector } from "../redux/hooks";
import { ChatHistoryItemWithMessageId } from "../redux/slices/sessionSlice";

/** True when this call is the built-in terminal command. */
export function isTerminalToolCall(
  toolCallState: ToolCallState | undefined,
): boolean {
  return (
    toolCallState?.toolCall?.function?.name ===
    BuiltInToolNames.RunTerminalCommand
  );
}

/** The status line core (or Move to background) wrote on the Terminal item. */
export function terminalStatusMessage(toolCallState: ToolCallState): string {
  return (
    toolCallState.output?.find((item) => item.name === "Terminal")?.status ?? ""
  );
}

/** The tool result already says this command is no longer running. */
export function commandResultFinished(toolCallState: ToolCallState): boolean {
  if (toolCallState.status === "errored") return true;
  const status = terminalStatusMessage(toolCallState);
  if (!status) return false;
  if (
    /moved to background|running in the background/i.test(status) &&
    !/^Command stopped/i.test(status)
  ) {
    return false;
  }
  return /^(Command completed|Command failed|Command timed out|Command stopped|Command not run|Command executed)/i.test(
    status,
  );
}

/**
 * Status line after a backgrounded process is no longer live. The tool
 * result still says it is running, because that message was already sent;
 * the card should match the exited process. The exit code is not in that
 * stored result, so the line says the command finished rather than that it
 * succeeded.
 */
export function backgroundedDisplayStatus(
  statusMessage: string,
  stillLive: boolean,
): string {
  if (stillLive) return statusMessage;
  if (
    /moved to background|running in the background/i.test(statusMessage) &&
    !/^Command stopped/i.test(statusMessage)
  ) {
    return "Command finished";
  }
  return statusMessage;
}

/** The command is in the background and has not been stopped. */
export function wasMovedToBackground(toolCallState: ToolCallState): boolean {
  if (commandResultFinished(toolCallState)) return false;
  const status = terminalStatusMessage(toolCallState);
  return (
    /moved to background|running in the background/i.test(status) &&
    !/^Command stopped/i.test(status)
  );
}

/**
 * Whether a poll that did not get a yes/no from the host should still treat
 * the command as live. A finished tool result wins: Stop must not stay.
 */
export function keepStopWhenPollFails(toolCallState: ToolCallState): boolean {
  return !commandResultFinished(toolCallState);
}

/** Every tool call in the session, including earlier turns. */
export function findHistoryToolCalls(
  history: readonly ChatHistoryItemWithMessageId[],
): ToolCallState[] {
  return history.flatMap((item) => item.toolCallStates ?? []);
}

/**
 * Terminal commands that were moved to the background and whose status still
 * says so. The process may already have ended; `useLiveBackgroundedTerminalIds`
 * asks core.
 */
export function findBackgroundedTerminalCalls(
  history: readonly ChatHistoryItemWithMessageId[],
): ToolCallState[] {
  return findHistoryToolCalls(history).filter(
    (tc) => isTerminalToolCall(tc) && wasMovedToBackground(tc),
  );
}

/** Output that records a backgrounded command the person ended. */
export function stoppedBackgroundOutput(
  toolCallState: ToolCallState,
): ContextItem[] {
  const existing = toolCallState.output?.find(
    (item) => item.name === "Terminal",
  );
  return [
    {
      name: "Terminal",
      description: "Terminal command output",
      content: existing?.content ?? "",
      status: "Command stopped",
      ...(existing?.commandOutput
        ? { commandOutput: existing.commandOutput }
        : {}),
    },
  ];
}

const POLL_MS = 1000;

/**
 * Tool-call ids of backgrounded terminal commands that core still reports as
 * running. Until the first answer, every candidate is treated as live so Stop
 * does not vanish for a moment after Move to background.
 */
export function useLiveBackgroundedTerminalIds(): string[] {
  const history = useAppSelector((state) => state.session.history);
  const candidateCalls = findBackgroundedTerminalCalls(history);
  const candidates = candidateCalls.map((tc) => tc.toolCallId);
  const candidateKey = candidates.join(",");
  const finishedKey = candidateCalls
    .map((tc) => (commandResultFinished(tc) ? "1" : "0"))
    .join(",");
  const ideMessenger = useContext(IdeMessengerContext);
  const [liveIds, setLiveIds] = useState<string[] | null>(null);

  useEffect(() => {
    const ids = candidateKey ? candidateKey.split(",") : [];
    if (ids.length === 0) {
      setLiveIds([]);
      return;
    }
    const finishedById = new Map(
      ids.map((id, i) => [id, finishedKey.split(",")[i] === "1"]),
    );
    let cancelled = false;
    const check = async () => {
      const next: string[] = [];
      for (const toolCallId of ids) {
        const finished = finishedById.get(toolCallId) === true;
        try {
          const result = await ideMessenger.request("process/isBackgrounded", {
            toolCallId,
          });
          if (result.status === "success") {
            if (result.content) next.push(toolCallId);
          } else if (!finished) {
            // Host did not answer: keep Stop only while the result still
            // says the command is in the background
            next.push(toolCallId);
          }
        } catch {
          if (!finished) next.push(toolCallId);
        }
      }
      if (!cancelled) setLiveIds(next);
    };
    void check();
    const timer = setInterval(() => void check(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [candidateKey, finishedKey, ideMessenger]);

  if (candidates.length === 0) return [];
  return liveIds ?? candidates;
}

/**
 * Whether this card's backgrounded process is still running. Until the first
 * answer, Stop stays so it does not vanish for a moment after Move to
 * background. After a real exit, Stop goes away. If the host does not answer
 * and the tool result already says the command finished, Stop goes away too.
 */
export function useLiveBackgroundedProcess(
  toolCallId: string | undefined,
  toolCallState: ToolCallState | undefined,
  watching: boolean,
): boolean {
  const ideMessenger = useContext(IdeMessengerContext);
  const finished = toolCallState ? commandResultFinished(toolCallState) : false;
  const [live, setLive] = useState(
    watching && Boolean(toolCallId) && !finished,
  );

  useEffect(() => {
    if (!watching || !toolCallId || finished) {
      setLive(false);
      return;
    }
    setLive(true);
    let cancelled = false;
    const check = async () => {
      try {
        const result = await ideMessenger.request("process/isBackgrounded", {
          toolCallId,
        });
        if (cancelled) return;
        if (result.status === "success") {
          setLive(Boolean(result.content));
        } else {
          setLive(!finished);
        }
      } catch {
        if (!cancelled) setLive(!finished);
      }
    };
    void check();
    const timer = setInterval(() => void check(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [watching, toolCallId, finished, ideMessenger]);

  return watching && Boolean(toolCallId) && live && !finished;
}
