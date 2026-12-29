// File name: respondToQuestion.ts
// © 2026 Schwarzemona All rights reserved.
import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import type { ContextItem } from "core";
import { acceptToolCall, updateToolCallOutput } from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";
import { findToolCallById } from "../util";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

/**
 * 回答文言を LLM へ返すツール出力文言へ整形する。
 * 選択肢のいずれかなら選択肢番号を、そうでなければ自由記述として報告する。
 */
export function formatQuestionAnswer(
  answer: string,
  options?: string[],
): string {
  if (options && options.length > 0) {
    const selectedIndex = options.indexOf(answer);
    if (selectedIndex !== -1) {
      return `ユーザーが選択肢 ${selectedIndex + 1} を選択: "${answer}"`;
    }
    return `ユーザーが自由記述で回答: "${answer}"`;
  }
  return `ユーザーの回答: "${answer}"`;
}

interface RespondToQuestionInputs {
  toolCallId: string;
  answer: string;
}

/**
 * ask_question ツール呼び出しに対するユーザー回答を確定し、
 * 会話のストリーミングを再開する。
 */
export const respondToQuestionThunk = createAsyncThunk<
  void,
  RespondToQuestionInputs,
  ThunkApiType
>(
  "chat/respondToQuestion",
  async ({ toolCallId, answer }, { dispatch, getState }) => {
    const toolCallState = findToolCallById(
      getState().session.history,
      toolCallId,
    );
    // 二重回答・中止済み・存在しない呼び出しは無視する
    if (toolCallState?.status !== "calling") {
      return;
    }

    const parsedOptions = toolCallState.parsedArgs?.options;
    const options: string[] | undefined = Array.isArray(parsedOptions)
      ? (parsedOptions as string[])
      : undefined;

    const contextItem: ContextItem = {
      name: "ユーザーの回答",
      description: "Ask Question への回答",
      content: formatQuestionAnswer(answer, options),
      hidden: false,
    };

    dispatch(updateToolCallOutput({ toolCallId, contextItems: [contextItem] }));
    dispatch(acceptToolCall({ toolCallId }));

    unwrapResult(await dispatch(streamResponseAfterToolCall({ toolCallId })));
  },
);
