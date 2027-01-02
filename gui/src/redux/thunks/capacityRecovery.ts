import type { SessionRequestFailure } from "core";
import { parseCapacityOverflow } from "core/llm/capacityOverflow";
import { isCompactionPlan, planCompaction } from "core/util/compactionPlan";
import { findLastIndex } from "core/util/findLast";
import { createElement } from "react";
import { CapacityRecoveryDialog } from "../../components/dialogs/CapacityRecoveryDialog";
import { noteContextWindow } from "../../util/chatDebugLog";
import { compiledPromptTokensFor } from "../../util/lastCompiledPrompt";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  abortStream,
  discardPartialReply,
  setActive,
} from "../slices/sessionSlice";
import { setDialogMessage, setShowDialog } from "../slices/uiSlice";
import type { AppThunkDispatch, RootState, ThunkExtrasType } from "../store";
import {
  compactAtToolRound,
  compactionFailureReason,
} from "./compactAtToolRound";
import {
  compactionPlanInput,
  compactionSizes,
  forceAtTokens,
  isLocalModel,
  plannedCompactionEnabled,
} from "./prepareCompaction";

/**
 * The server had no room for the conversation to grow (a capacity overflow,
 * core/llm/capacityOverflow.ts): the conversation is too big for what the
 * server can hold now, not for the model's window, so sending it again as it
 * is fails again sooner or later. Instead, once per turn:
 *
 *  1. the person is asked whether to compact and lower the window
 *     Continuous plans for; keeping the configured window records nothing;
 *  2. if they agree, the size it failed at is remembered (core lowers the
 *     window compaction plans for to it, less a margin,
 *     core/util/measuredCapacity.ts);
 *  3. the partial reply is dropped, so nothing is shown twice and no tool
 *     call is left that never ran;
 *  4. the conversation is compacted for the lowered window, as a tool round
 *     compacts (compactAtToolRound.ts): a local server makes the summary from
 *     the prompt it holds; Stop stops it;
 *  5. the request goes out again, once.
 *
 * It does not compact with planned compaction off
 * (`contextManagement.plannedCompaction: false`, or a cloud model, where it
 * is off unless set), and a second capacity failure in the same turn is
 * shown, not retried: there is never a loop. Each refusal says what was
 * tried, in a sentence the error dialog shows.
 */

export type CapacityRecovery =
  | { kind: "retry"; failure: CapacityFailureSizes }
  | { kind: "stopped"; failure: CapacityFailureSizes }
  | { kind: "show"; detail: string; failure: CapacityFailureSizes };

export type CapacityFailureSizes = Pick<
  SessionRequestFailure,
  "positions" | "contextLength" | "limit" | "recovery" | "compactedTo"
>;

/** Turns that used their one retry: the session and the turn's message. */
const retriedTurns = new Set<string>();

/** For tests. */
export function resetCapacityRetries(): void {
  retriedTurns.clear();
}

function turnKey(state: RootState): string {
  const history = state.session.history;
  const user = findLastIndex(history, (h) => h.message.role === "user");
  return `${state.session.id}\n${history[user]?.message.id ?? user}`;
}

/** The conversation's size as sent, partial reply included: estimated and scaled to the server's count. */
export function conversationTokens(state: RootState): number | undefined {
  const sizes = compactionSizes(state);
  if (!sizes) return undefined;
  const total = sizes.head + sizes.span + sizes.tail;
  return total > 0 ? total : undefined;
}

/**
 * The size to remember for a capacity failure: the count the server named,
 * else core's count of the prompt that just failed plus the reply that
 * streamed, else the 4-character estimate.
 */
export function capacityFailureTokens(
  state: RootState,
  message?: string,
): number | undefined {
  const named = parseCapacityOverflow(message)?.positions;
  if (named !== undefined) return named;
  const compiled = compiledPromptTokensFor(state.session.id);
  if (compiled !== undefined) {
    const last = state.session.history.at(-1)?.message;
    const reply =
      last?.role === "assistant"
        ? Math.ceil(
            (typeof last.content === "string"
              ? last.content.length
              : JSON.stringify(last.content ?? "").length) / 4,
          )
        : 0;
    return compiled + reply;
  }
  return conversationTokens(state);
}

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * Ask whether to compact and lower the window. Closing the dialog, Escape
 * and Keep all keep the configured window. Resolves false when the person
 * declines.
 */
async function askToLowerWindow(args: {
  dispatch: AppThunkDispatch;
  getState: () => RootState;
  text: string;
  configured?: number;
  signal?: AbortSignal;
}): Promise<boolean> {
  const { dispatch, getState, text, configured, signal } = args;
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    const finish = (lower: boolean) => {
      if (settled) return;
      settled = true;
      if (poll !== undefined) clearInterval(poll);
      dispatch(setShowDialog(false));
      dispatch(setDialogMessage(undefined));
      resolve(lower);
    };
    dispatch(
      setDialogMessage(
        createElement(CapacityRecoveryDialog, {
          text,
          configured,
          onLower: () => finish(true),
          onKeep: () => finish(false),
        }),
      ),
    );
    dispatch(setShowDialog(true));
    // Overlay click and Escape hide the dialog without a button. Stop
    // closes it too, and a later Lower click is ignored.
    poll = setInterval(() => {
      if (settled) return;
      if (signal?.aborted || !getState().ui.showDialog) finish(false);
    }, 100);
  });
}

export async function recoverFromCapacityOverflow(args: {
  dispatch: AppThunkDispatch;
  getState: () => RootState;
  extra: ThunkExtrasType;
  message?: string;
}): Promise<CapacityRecovery> {
  const { dispatch, getState, extra, message } = args;
  const state = getState();
  const turnSignal = state.session.streamAborter.signal;
  const model = selectSelectedChatModel(state);
  const positions = capacityFailureTokens(state, message);
  const failure: CapacityFailureSizes = {
    ...(positions !== undefined && { positions }),
    ...(model?.contextLength !== undefined && {
      contextLength: model.contextLength,
    }),
  };
  const show = (
    recovery: SessionRequestFailure["recovery"],
    detail: string,
  ): CapacityRecovery => {
    noteContextWindow(detail);
    return { kind: "show", detail, failure: { ...failure, recovery } };
  };

  const configured =
    model?.uncappedContextLength ?? model?.contextLength ?? undefined;
  let window = model?.contextLength;
  if (positions !== undefined) {
    window = Math.min(window ?? Infinity, Math.floor(positions * 0.9));
  }
  const size =
    positions !== undefined ? ` at about ${fmt(positions)} tokens` : "";
  const plannedText =
    window !== undefined && Number.isFinite(window) ? fmt(window) : undefined;
  const configuredText =
    configured !== undefined ? fmt(configured) : "the configured window";

  if (!model) return show("compaction-failed", `No model is selected.`);

  // 1. One retry per turn: a second failure is shown, not asked again
  const key = turnKey(state);
  if (retriedTurns.has(key)) {
    const limit =
      plannedText !== undefined
        ? ` Compaction now plans for ${plannedText} tokens for this model; clear it with \`continuous facts --model ${model.model} --clear-capacity\`.`
        : "";
    return show(
      "already-retried",
      `The server had no room for the conversation${size}. It was already compacted and sent again once in this turn, so it was not tried again.${limit}`,
    );
  }

  const agreed = await askToLowerWindow({
    dispatch,
    getState,
    configured,
    signal: turnSignal,
    text: plannedText
      ? `The server had no room for this conversation${size}. Compact it and plan for ${plannedText} tokens for this model, instead of the configured ${configuredText}?`
      : `The server had no room for this conversation${size}. Compact it and lower the window Continuous plans for, instead of keeping ${configuredText}?`,
  });
  if (!agreed) {
    if (turnSignal.aborted) {
      return { kind: "stopped", failure: { ...failure, recovery: "stopped" } };
    }
    try {
      await extra.ideMessenger.request("llm/clearCapacityLimit", {
        title: model.title,
      });
    } catch {
      // The configured window is kept even if the old measurement stays
    }
    return show(
      "declined",
      `The server had no room for the conversation${size}. The configured window of ${configuredText} tokens was kept.`,
    );
  }

  // 2. Remember the size, so compaction plans for it from now on
  if (positions !== undefined) {
    try {
      const recorded = await extra.ideMessenger.request(
        "llm/recordCapacityOverflow",
        { title: model.title, positions },
      );
      const content =
        recorded.status === "success" ? recorded.content : undefined;
      if (content?.limit !== undefined) failure.limit = content.limit;
      if (content?.contextLength !== undefined) {
        window = Math.min(window ?? Infinity, content.contextLength);
      }
    } catch {
      // advisory: compaction below still plans for the smaller window
    }
  }
  if (positions !== undefined) {
    window = Math.min(window ?? Infinity, Math.floor(positions * 0.9));
  }
  const limit =
    window !== undefined && Number.isFinite(window)
      ? ` Compaction now plans for ${fmt(window)} tokens for this model; clear it with \`continuous facts --model ${model.model} --clear-capacity\`.`
      : "";

  if (!plannedCompactionEnabled(model)) {
    return show(
      "compaction-off",
      `The server had no room for the conversation${size}. It was not compacted because compaction is off for this model (contextManagement.plannedCompaction); compact it or start a new session, then send again.${limit}`,
    );
  }
  if (!isLocalModel(model)) {
    return show(
      "not-local",
      `The server had no room for the conversation${size}. It was not compacted: the summary is made by itself only on a local server. Compact it or start a new session, then send again.${limit}`,
    );
  }

  // 3. Compact for the lowered window, on the conversation without the
  // partial reply (it is asked for again)
  dispatch(discardPartialReply());
  const input = compactionPlanInput(getState());
  const planned =
    input && window !== undefined && Number.isFinite(window)
      ? planCompaction({
          ...input,
          window: Math.min(input.window, window),
          previous: getState().session.compactionPlan,
        })
      : undefined;
  if (!planned || !isCompactionPlan(planned)) {
    return show(
      "nothing-to-compact",
      `The server had no room for the conversation${size}. Compaction could not free room: there is nothing before the newest turns to summarise. Start a new session, or shorten the newest messages.${limit}`,
    );
  }

  retriedTurns.add(key);
  dispatch(setActive());
  if (getState().session.streamAborter.signal.aborted) {
    dispatch(abortStream());
  }
  const result = await compactAtToolRound({
    need: { plan: planned, model },
    dispatch,
    getState,
    extra,
    signal: getState().session.streamAborter.signal,
  });
  if (result === "aborted") {
    return { kind: "stopped", failure: { ...failure, recovery: "stopped" } };
  }
  if (result !== "summarized" && result !== "applied-prepared") {
    const why = compactionFailureReason()?.trim();
    return show(
      "compaction-failed",
      `The server had no room for the conversation${size}. Compacting it failed: the summary could not be built${why ? ` (${why})` : ""}, so it was not sent again.${limit}`,
    );
  }
  const after = conversationTokens(getState());
  const room = forceAtTokens(planned, model);
  if (after !== undefined && after >= room) {
    return show(
      "compaction-failed",
      `The server had no room for the conversation${size}. It was compacted to about ${fmt(after)} tokens, which is still too close to what the server holds, so it was not sent again. Start a new session to go on.${limit}`,
    );
  }
  // 4. The caller sends it again
  return {
    kind: "retry",
    failure: {
      ...failure,
      recovery: "compacted-retry",
      ...(after !== undefined && { compactedTo: after }),
    },
  };
}
