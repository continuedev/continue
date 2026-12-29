// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import type {
  ChatMessage,
  LLMFullCompletionOptions,
  ModelDescription,
  ReasoningEffort,
  RuleMetadata,
} from "core";
import type { ToCoreProtocol } from "core/protocol";
import { BUILT_IN_GROUP_NAME } from "core/tools/builtIn";
import { selectActiveTools } from "../selectors/selectActiveTools";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  abortStream,
  addPromptCompletionPair,
  errorToolCall,
  setActive,
  setAppliedRulesAtIndex,
  setCompactionLoading,
  setContextPercentage,
  setInactive,
  setInlineErrorMessage,
  setIsPruned,
  setToolGenerated,
  streamUpdate,
} from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";
import { constructMessages } from "../util/constructMessages";

import { getSupportedReasoningEfforts } from "core/llm/reasoningEfforts";
import { modelSupportsNativeTools } from "core/llm/toolSupport";
import { applyToolOverrides } from "core/tools/applyToolOverrides";
import { addSystemMessageToolsToSystemMessage } from "core/tools/systemMessageTools/buildToolsSystemMessage";
import { interceptSystemToolCalls } from "core/tools/systemMessageTools/interceptSystemToolCalls";
import { SystemMessageToolCodeblocksFramework } from "core/tools/systemMessageTools/toolCodeblocks";

import {
  AUTO_COMPACT_THRESHOLD,
  selectCompactionCutoffIndex,
} from "core/util/compactionCutoff";
import {
  selectCurrentToolCalls,
  selectPendingToolCalls,
} from "../selectors/selectToolCalls";
import { getBaseSystemMessage } from "../util/getBaseSystemMessage";
import { callToolById } from "./callToolById";
import { evaluateToolPolicies } from "./evaluateToolPolicies";
import { preprocessToolCalls } from "./preprocessToolCallArgs";
import { loadSession, saveCurrentSession } from "./session";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

/**
 * Builds completion options with reasoning configuration based on session state and model capabilities.
 *
 * @param baseOptions - Base completion options to extend
 * @param hasReasoningEnabled - Whether reasoning is enabled in the session
 * @param model - The selected model with provider and completion options
 * @returns Completion options with reasoning configuration
 */
export function buildReasoningCompletionOptions(
  baseOptions: LLMFullCompletionOptions,
  hasReasoningEnabled: boolean | undefined,
  model: ModelDescription,
  reasoningEffort?: ReasoningEffort,
): LLMFullCompletionOptions {
  if (hasReasoningEnabled === undefined) {
    return baseOptions;
  }

  const reasoningOptions: LLMFullCompletionOptions = {
    ...baseOptions,
    reasoning: !!hasReasoningEnabled,
  };

  if (!hasReasoningEnabled) {
    return reasoningOptions;
  }

  if (getSupportedReasoningEfforts(model).length) {
    // 強度で推論を制御する provider に budget を送らない。
    // 未設定であれば core 側で従来の "medium" になる。
    reasoningOptions.reasoningEffort = reasoningEffort;
  } else {
    reasoningOptions.reasoningBudgetTokens =
      model.completionOptions?.reasoningBudgetTokens ?? 2048;
  }

  return reasoningOptions;
}

export const streamNormalInput = createAsyncThunk<
  void,
  {
    legacySlashCommandData?: ToCoreProtocol["llm/streamChat"][0]["legacySlashCommandData"];
    depth?: number;
    /**
     * 末尾の assistant メッセージに対する continuation (assistant prefill) として送信する。
     * user メッセージの追加は呼び出し側の責務で、history をそのまま送信する。
     */
    isContinuation?: boolean;
  },
  ThunkApiType
>(
  "chat/streamNormalInput",
  async (
    { legacySlashCommandData, depth = 0, isContinuation = false },
    { dispatch, extra, getState },
    // slash command 経路・tool call の継続ループ・例外処理が集中して complexity 53。
    // 分割は挙動に直結するため別作業とし、閾値超過を明示して許容する。
    // eslint-disable-next-line complexity
  ) => {
    if (process.env.NODE_ENV === "test" && depth > 50) {
      const message = `テストで最大ストリーム深度 ${50} に達しました`;
      console.error(message, JSON.stringify(getState(), null, 2));
      throw new Error(message);
    }
    const state = getState();
    const selectedChatModel = selectSelectedChatModel(state);

    if (!selectedChatModel) {
      throw new Error("チャットモデルが選択されていません");
    }

    // Get tools and apply model-level overrides (disabled, description, etc.)
    let activeTools = selectActiveTools(state);
    if (selectedChatModel.toolOverrides?.length) {
      const { tools: overriddenTools, errors } = applyToolOverrides(
        activeTools,
        selectedChatModel.toolOverrides,
      );
      activeTools = overriddenTools;
      for (const error of errors) {
        if (!error.fatal) {
          console.warn(`Tool override warning: ${error.message}`);
        }
      }
    }

    // Use the centralized selector to determine if system message tools should be used
    const useNativeTools = state.config.config.experimental
      ?.onlyUseSystemMessageTools
      ? false
      : modelSupportsNativeTools(selectedChatModel);
    const systemToolsFramework = !useNativeTools
      ? new SystemMessageToolCodeblocksFramework()
      : undefined;

    // Construct completion options
    let completionOptions: LLMFullCompletionOptions = {};
    if (useNativeTools && activeTools.length > 0) {
      completionOptions = {
        tools: activeTools,
      };
    }

    completionOptions = buildReasoningCompletionOptions(
      completionOptions,
      state.session.hasReasoningEnabled,
      selectedChatModel,
      state.session.reasoningEffort,
    );

    // Anthropic の assistant prefill は temperature=1 が必須のため、
    // continuation 送信時は他の provider でも一律に 1 へ揃える。
    if (isContinuation) {
      completionOptions = { ...completionOptions, temperature: 1 };
    }

    // Construct messages (excluding system message)
    const baseSystemMessage = getBaseSystemMessage(
      state.session.mode,
      selectedChatModel,
      activeTools,
    );

    const systemMessage = systemToolsFramework
      ? addSystemMessageToolsToSystemMessage(
          systemToolsFramework,
          baseSystemMessage,
          activeTools,
        )
      : baseSystemMessage;

    // 矢印関数にしているのは、null チェック後のクロージャで selectedChatModel の狭められた型を保持するため
    const buildAndCompileMessages = async (
      beginStreaming: boolean,
    ): Promise<{
      compiledChatMessages: ChatMessage[];
      appliedRules: RuleMetadata[];
      contextPercentage: number;
    } | null> => {
      const withoutMessageIds = getState().session.history.map((item) => {
        const { id: _id, ...messageWithoutId } = item.message;
        return { ...item, message: messageWithoutId };
      });

      const { messages, appliedRules, appliedRuleIndex } = constructMessages(
        withoutMessageIds,
        systemMessage,
        getState().config.config.rules,
        getState().ui.ruleSettings,
        systemToolsFramework,
      );

      // TODO parallel tool calls will cause issues with this
      // because there will be multiple tool messages, so which one should have applied rules?
      dispatch(
        setAppliedRulesAtIndex({
          index: appliedRuleIndex,
          appliedRules: appliedRules,
        }),
      );

      if (beginStreaming) {
        dispatch(setActive());
        dispatch(setInlineErrorMessage(undefined));
      }

      const precompiledRes = await extra.ideMessenger.request(
        "llm/compileChat",
        {
          messages,
          options: completionOptions,
        },
      );

      if (precompiledRes.status === "error") {
        if (precompiledRes.error.includes("Not enough context")) {
          dispatch(setInlineErrorMessage("out-of-context"));
          dispatch(setInactive());
          return null;
        } else {
          throw new Error(precompiledRes.error);
        }
      }

      const { compiledChatMessages, didPrune, contextPercentage } =
        precompiledRes.content;

      dispatch(setIsPruned(didPrune));
      dispatch(setContextPercentage(contextPercentage));

      return { compiledChatMessages, appliedRules, contextPercentage };
    };

    // tool ループは user ターン無しで継続されるため、閾値到達時に送信前へ
    // 自動圧縮を挟み、summary をシステムメッセージ経由で復元させる
    const tryAutomaticCompaction = async (
      sessionId: string,
    ): Promise<boolean> => {
      const contextLength = selectedChatModel.contextLength;
      if (!contextLength) {
        return false;
      }
      const cutoffIndex = selectCompactionCutoffIndex({
        history: getState().session.history,
        contextLength,
      });
      if (cutoffIndex < 0) {
        return false;
      }

      // compact は core 側 HistoryManager の永続化履歴を読むため先に保存する
      await dispatch(
        saveCurrentSession({
          openNewSession: false,
          generateTitle: false,
        }),
      );

      // 手動圧縮と同じ「会話の要約を生成中」表示(cutoff index の ConversationSummary)を出す
      dispatch(setCompactionLoading({ index: cutoffIndex, loading: true }));
      const compactRes = await extra.ideMessenger.request(
        "conversation/compact",
        { index: cutoffIndex, sessionId },
        getState().session.streamAborter.signal,
      );
      if (compactRes.status === "error") {
        console.error(
          "Automatic conversation compaction failed:",
          compactRes.error,
        );
      }
      dispatch(setCompactionLoading({ index: cutoffIndex, loading: false }));

      if (compactRes.status === "error") {
        return false;
      }
      // 停止で streamAborter が abort されたら loadSession せず中断状態を維持する
      if (!getState().session.isStreaming) {
        return false;
      }
      await dispatch(loadSession({ sessionId, saveCurrentSession: false }));
      return true;
    };

    let compiled = await buildAndCompileMessages(true);
    if (!compiled) {
      return;
    }

    const sessionId = getState().session.id;
    const autoCompactEnabled =
      getState().config.config.experimental?.autoCompactConversation ?? true;
    if (
      autoCompactEnabled &&
      sessionId &&
      compiled.contextPercentage >= AUTO_COMPACT_THRESHOLD &&
      (await tryAutomaticCompaction(sessionId))
    ) {
      compiled = await buildAndCompileMessages(false);
      if (!compiled) {
        return;
      }
      // loadSession の newSession が isStreaming を戻すため、ストリーム状態を再有効化する
      dispatch(setActive());
    }

    // 停止済みなら回答生成の API 要求自体を発火しない。
    // abort 済み signal では IdeMessenger が "abort" を post できないため、
    // 発火させると core 側の streamChat が走り続けて料金だけ発生する。
    if (!getState().session.isStreaming) {
      return;
    }

    const { compiledChatMessages } = compiled;

    // 自動圧縮時は loadSession が streamAborter を再生成するため最新を取得する
    const streamAborter = getState().session.streamAborter;
    try {
      let gen = extra.ideMessenger.llmStreamChat(
        {
          completionOptions,
          title: selectedChatModel.title,
          messages: compiledChatMessages,
          legacySlashCommandData,
          messageOptions: { precompiled: true },
        },
        streamAborter.signal,
      );
      if (systemToolsFramework && activeTools.length > 0) {
        gen = interceptSystemToolCalls(
          gen,
          streamAborter,
          systemToolsFramework,
        );
      }

      let next = await gen.next();
      while (!next.done) {
        if (!getState().session.isStreaming) {
          dispatch(abortStream());
          break;
        }

        dispatch(streamUpdate(next.value));
        next = await gen.next();
      }

      // Attach prompt log and end thinking for reasoning models
      if (next.done && next.value) {
        dispatch(addPromptCompletionPair([next.value]));
      }
    } catch (e) {
      const toolCallsToCancel = selectCurrentToolCalls(getState());
      if (
        toolCallsToCancel.length > 0 &&
        e instanceof Error &&
        e.message.toLowerCase().includes("premature close")
      ) {
        for (const tc of toolCallsToCancel) {
          dispatch(
            errorToolCall({
              toolCallId: tc.toolCallId,
              output: [
                {
                  name: "ツール呼び出しエラー",
                  description: "早期終了",
                  content: `"Premature Close"エラー: このツール呼び出しは、引数のストリーミングに時間がかかりすぎたか、ネットワークの問題によりストリームの途中で中断されました。操作をより小さなチャンクに分割するか、別の方法を試して再試行してください`,
                  icon: "problems",
                },
              ],
            }),
          );
        }
      } else {
        throw e;
      }
    }

    // Tool call sequence:
    // 1. Mark generating tool calls as generated
    const state1 = getState();
    if (streamAborter.signal.aborted || !state1.session.isStreaming) {
      return;
    }
    const originalToolCalls = selectCurrentToolCalls(state1);
    const generatingCalls = originalToolCalls.filter(
      (tc) => tc.status === "generating",
    );
    for (const { toolCallId } of generatingCalls) {
      dispatch(
        setToolGenerated({
          toolCallId,
          tools: state1.config.config.tools,
        }),
      );
    }

    // 2. Pre-process args to catch invalid args before checking policies
    const state2 = getState();
    if (streamAborter.signal.aborted || !state2.session.isStreaming) {
      return;
    }
    const generatedCalls2 = selectPendingToolCalls(state2);
    await preprocessToolCalls(dispatch, extra.ideMessenger, generatedCalls2);

    // 3. Security check: evaluate updated policies based on args
    const state3 = getState();
    if (streamAborter.signal.aborted || !state3.session.isStreaming) {
      return;
    }
    const generatedCalls3 = selectPendingToolCalls(state3);
    const toolPolicies = state3.ui.toolSettings;
    const policies = await evaluateToolPolicies(
      dispatch,
      extra.ideMessenger,
      activeTools,
      generatedCalls3,
      toolPolicies,
    );
    const autoApprovedPolicies = policies.filter(
      ({ policy }) => policy === "allowedWithoutPermission",
    );
    const needsApprovalPolicies = policies.filter(
      ({ policy }) => policy === "allowedWithPermission",
    );

    // 4. Execute remaining tool calls
    if (originalToolCalls.length === 0) {
      dispatch(setInactive());
    } else if (needsApprovalPolicies.length > 0) {
      const builtInReadonlyAutoApproved = autoApprovedPolicies.filter(
        ({ toolCallState }) =>
          toolCallState.tool?.group === BUILT_IN_GROUP_NAME &&
          toolCallState.tool?.readonly,
      );

      if (builtInReadonlyAutoApproved.length > 0) {
        const state4 = getState();
        if (streamAborter.signal.aborted || !state4.session.isStreaming) {
          return;
        }
        await Promise.all(
          builtInReadonlyAutoApproved.map(async ({ toolCallState }) => {
            unwrapResult(
              await dispatch(
                callToolById({
                  toolCallId: toolCallState.toolCallId,
                  isAutoApproved: true,
                  depth: depth + 1,
                }),
              ),
            );
          }),
        );
      }

      dispatch(setInactive());
    } else {
      // auto stream cases increase thunk depth by 1 for debugging
      const state4 = getState();
      const generatedCalls4 = selectPendingToolCalls(state4);
      if (streamAborter.signal.aborted || !state4.session.isStreaming) {
        return;
      }
      if (generatedCalls4.length > 0) {
        await Promise.all(
          generatedCalls4.map(async ({ toolCallId }) => {
            unwrapResult(
              await dispatch(
                callToolById({
                  toolCallId,
                  isAutoApproved: true,
                  depth: depth + 1,
                }),
              ),
            );
          }),
        );
      } else {
        for (const { toolCallId } of originalToolCalls) {
          unwrapResult(
            await dispatch(
              streamResponseAfterToolCall({
                toolCallId,
                depth: depth + 1,
              }),
            ),
          );
        }
      }
    }
  },
);
