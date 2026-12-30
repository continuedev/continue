import type { Middleware } from "@reduxjs/toolkit";
import { noteStreamStop, noteToolFailure } from "../util/chatDebugLog";
import { stampedSessionId } from "./sessions/middleware";
import { selectRuntime } from "./sessions/scope";
import {
  errorToolCall,
  noteStreamSent,
  setInactive,
} from "./slices/sessionSlice";
import type { RootState } from "./store";
import { reportOverlap } from "./util/concurrentStreams";

function toolName(
  history: readonly {
    toolCallStates?: readonly {
      toolCallId: string;
      toolCall?: { function?: { name?: string } };
    }[];
  }[],
  id: string,
): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const found = history[i].toolCallStates?.find(
      (call) => call.toolCallId === id,
    );
    if (found) return found.toolCall?.function?.name || id;
  }
  return id;
}

/**
 * Records tool failures and empty stream stops from actions that already
 * exist. It does not change those actions or the session history.
 *
 * An action stamped for a session (`meta.sessionId`) is read against that
 * session's history, which may be a parked one. One for a session that is
 * gone was dropped, so there is nothing to record.
 */
export const chatDebugMiddleware: Middleware = (api) => (next) => (action) => {
  // A request sent while the last one still streams: reported, not stopped
  if (noteStreamSent.match(action)) {
    const sender = stampedSessionId(action);
    const before = api.getState() as RootState;
    reportOverlap(
      (sender ? selectRuntime(before, sender) : before.session)?.streamActivity,
    );
  }
  const result = next(action);
  if (!setInactive.match(action) && !errorToolCall.match(action)) {
    return result;
  }
  const state = api.getState() as RootState;
  const id = stampedSessionId(action);
  const history = id
    ? selectRuntime(state, id)?.history
    : state.session.history;
  if (!history) return result;
  if (setInactive.match(action)) {
    noteStreamStop(history);
  } else if (errorToolCall.match(action)) {
    const output = action.payload.output?.[0];
    noteToolFailure(
      toolName(history, action.payload.toolCallId),
      output?.description || output?.content,
    );
  }
  return result;
};
