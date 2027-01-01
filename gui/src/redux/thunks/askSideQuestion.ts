import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ChatMessage, LLMFullCompletionOptions } from "core";
import { renderChatMessage } from "core/util/messageContent";

import { SIDE_QUESTION_INSTRUCTION } from "../../util/sideQuestion";
import {
  INITIAL_PROMPT_CACHE_STATE,
  resolvePromptCache,
} from "../../util/promptCache";
import { splitPromptProgress } from "../../util/promptProgress";
import { selectCacheSetting } from "../selectors/selectCacheSetting";
import { selectSelectedChatModel } from "../slices/configSlice";
import { clearSideQuestion, setSideQuestion } from "../slices/uiSlice";
import { ThunkApiType } from "../store";
import { buildChatRequest } from "../util/buildChatRequest";

let sideAbort: AbortController | undefined;

export function abortSideQuestion(): void {
  sideAbort?.abort();
  sideAbort = undefined;
}

function withoutTools(
  options: LLMFullCompletionOptions,
): LLMFullCompletionOptions {
  const { tools: _tools, toolChoice: _toolChoice, ...rest } = options;
  return rest;
}

function assistantText(messages: ChatMessage[]): string {
  return messages
    .filter((m) => m.role === "assistant")
    .map((m) => renderChatMessage(m))
    .join("");
}

/**
 * One answer from the current conversation. Does not write history, the
 * message queue, the prompt-cache ledger, or the running turn.
 */
export const askSideQuestion = createAsyncThunk<
  void,
  { question: string },
  ThunkApiType
>("ui/askSideQuestion", async ({ question }, { dispatch, extra, getState }) => {
  abortSideQuestion();
  const aborter = new AbortController();
  sideAbort = aborter;

  const trimmed = question.trim();
  if (!trimmed) {
    dispatch(
      setSideQuestion({
        question: "",
        answer: "",
        status: "error",
        error: "Type a question after /btw.",
      }),
    );
    return;
  }

  dispatch(
    setSideQuestion({
      question: trimmed,
      answer: "",
      status: "loading",
    }),
  );

  const state = getState();
  const model = selectSelectedChatModel(state);
  if (!model) {
    dispatch(
      setSideQuestion({
        question: trimmed,
        answer: "",
        status: "error",
        error: "No chat model selected.",
      }),
    );
    return;
  }

  try {
    const built = buildChatRequest(state);
    // Same conversation prefix as the last turn, tools left off, instruction
    // after the history so a cache point on the conversation still matches.
    const cacheResolution = resolvePromptCache(
      model,
      selectCacheSetting(state),
      state.session.promptCache ?? INITIAL_PROMPT_CACHE_STATE,
      Date.now(),
      state.session.mode,
    );
    const completionOptions = withoutTools({
      ...built.completionOptions,
      ...cacheResolution.options,
    });

    const messages: ChatMessage[] = [
      ...built.messages,
      {
        role: "user",
        content: `${SIDE_QUESTION_INSTRUCTION}\n\n${trimmed}`,
      },
    ];

    const precompiledRes = await extra.ideMessenger.request("llm/compileChat", {
      messages,
      options: completionOptions,
    });
    if (precompiledRes.status === "error") {
      throw new Error(precompiledRes.error);
    }
    const compiled = precompiledRes.content.compiledChatMessages;
    const toSend = compiled.length > 0 ? compiled : messages;

    let answer = "";
    const gen = extra.ideMessenger.llmStreamChat(
      {
        completionOptions,
        title: model.title,
        messages: toSend,
        sessionId: state.session.id,
        messageOptions: { precompiled: true },
        blocksBusy: false,
      },
      aborter.signal,
    );

    let next = await gen.next();
    while (!next.done) {
      if (aborter.signal.aborted) return;
      const { reply } = splitPromptProgress(next.value);
      const chunk = assistantText(reply);
      if (chunk) {
        answer += chunk;
        dispatch(
          setSideQuestion({
            question: trimmed,
            answer,
            status: "loading",
          }),
        );
      }
      next = await gen.next();
    }

    if (aborter.signal.aborted) return;

    dispatch(
      setSideQuestion({
        question: trimmed,
        answer: answer.trim() || "No answer.",
        status: "ready",
      }),
    );
  } catch (error) {
    if (aborter.signal.aborted) return;
    dispatch(
      setSideQuestion({
        question: trimmed,
        answer: "",
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  } finally {
    if (sideAbort === aborter) {
      sideAbort = undefined;
    }
  }
});

export const dismissSideQuestion = createAsyncThunk<void, void, ThunkApiType>(
  "ui/dismissSideQuestion",
  async (_, { dispatch }) => {
    abortSideQuestion();
    dispatch(clearSideQuestion());
  },
);
