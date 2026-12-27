// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import {
  ArrowLeftIcon,
  ChatBubbleOvalLeftIcon,
} from "@heroicons/react/24/outline";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Editor, JSONContent } from "@tiptap/react";
import type { ChatHistoryItem, ContextItem, InputModifiers } from "core";
import { renderChatMessage } from "core/util/messageContent";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ErrorBoundary } from "react-error-boundary";
import { useStore } from "react-redux";
import styled from "styled-components";
import { Button, lightGray, vscBackground } from "../../components";
import { FatalErrorIndicator } from "../../components/config/FatalErrorNotice";
import { DeprecationBanner } from "../../components/DeprecationBanner";
import { useFindWidget } from "../../components/find/FindWidget";
import TimelineItem from "../../components/gui/TimelineItem";
import { NewSessionButton } from "../../components/mainInput/belowMainInput/NewSessionButton";
import ThinkingBlockPeek from "../../components/mainInput/belowMainInput/ThinkingBlockPeek";
import ContinueInputBox from "../../components/mainInput/ContinueInputBox";
import InlineErrorMessage from "../../components/mainInput/InlineErrorMessage";
import { useOnboardingCard } from "../../components/OnboardingCard/hooks/useOnboardingCard";
import ConversationSummary from "../../components/StepContainer/ConversationSummary";
import StepContainer from "../../components/StepContainer/StepContainer";
import { TabBar } from "../../components/TabBar/TabBar";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useWebviewListener } from "../../hooks/useWebviewListener";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import {
  selectDoneApplyStates,
  selectPendingToolCalls,
} from "../../redux/selectors/selectToolCalls";
import type { ChatHistoryItemWithMessageId } from "../../redux/slices/sessionSlice";
import {
  cancelToolCall,
  newSession,
  updateToolCallOutput,
} from "../../redux/slices/sessionSlice";
import type { RootState } from "../../redux/store";
import { cancelStream } from "../../redux/thunks/cancelStream";
import { streamEditThunk } from "../../redux/thunks/edit";
import { loadLastSession } from "../../redux/thunks/session";
import { streamResponseThunk } from "../../redux/thunks/streamResponse";
import { isMetaEquivalentKeyPressed } from "../../util";
import { EmptyChatBody } from "./EmptyChatBody";
import { ExploreDialogWatcher } from "./ExploreDialogWatcher";
import { estimateHistoryItemSize } from "./historyItemSize";
import { ToolCallDiv } from "./ToolCallDiv";

// Helper function to find the index of the latest conversation summary
function findLatestSummaryIndex(history: ChatHistoryItem[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].conversationSummary) {
      return i;
    }
  }
  return -1; // No summary found
}

const StepsDiv = styled.div`
  position: relative;
  background-color: transparent;
  /* 本文からの左字下げ幅の単一の源。推論・ツール実行のルートで参照する */
  --chat-indent: 1.25rem;

  .thread-message {
    margin: 0 0 0 1px;
  }
`;

export const MAIN_EDITOR_INPUT_ID = "main-editor-input";

function fallbackRender({
  error,
  resetErrorBoundary,
}: {
  error: unknown;
  resetErrorBoundary: (...args: unknown[]) => void;
}) {
  // Call resetErrorBoundary() to reset the error boundary and retry the render.

  const err = error as { message?: string; stack?: string };

  return (
    <div
      role="alert"
      className="px-2"
      style={{ backgroundColor: vscBackground }}
    >
      <p>問題が発生しました:</p>
      <pre style={{ color: "red" }}>{err.message}</pre>
      <pre style={{ color: lightGray }}>{err.stack}</pre>

      <div className="text-center">
        <Button onClick={resetErrorBoundary}>再起動</Button>
      </div>
    </div>
  );
}

// チャット画面の状態・購読・描画が集約されており 520 行。
// 分割は別作業とし、閾値超過を明示して許容する。
// eslint-disable-next-line max-lines-per-function
export function Chat() {
  const dispatch = useAppDispatch();
  const ideMessenger = use(IdeMessengerContext);
  const reduxStore = useStore<RootState>();
  const onboardingCard = useOnboardingCard();
  const showSessionTabs = useAppSelector(
    (store) => store.config.config.ui?.showSessionTabs,
  );
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  // Chat は会話欄として常に描画される(設定は右側パネルとして会話欄と併存するため、
  // ルートによる表示/非表示の判定は行わない)
  const [stepsOpen] = useState<(boolean | undefined)[]>([]);
  const mainTextInputRef = useRef<HTMLInputElement>(null);
  const stepsDivRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const history = useAppSelector((state) => state.session.history);
  const historyLength = useAppSelector((state) => state.session.history.length);
  const historyRef = useRef(history);
  historyRef.current = history;
  const showChatScrollbar = useAppSelector(
    (state) => state.config.config.ui?.showChatScrollbar,
  );
  const isInEdit = useAppSelector((store) => store.session.isInEdit);

  const sessionId = useAppSelector((state) => state.session.id);
  const lastSessionId = useAppSelector((state) => state.session.lastSessionId);
  const hasDismissedExploreDialog = useAppSelector(
    (state) => state.ui.hasDismissedExploreDialog,
  );
  // 最新の圧縮サマリー位置を一度だけ算出(アイテム毎の再計算=O(n^2)を避ける)
  const latestSummaryIndex = useMemo(
    () => findLatestSummaryIndex(historyRef.current),
    // historyRef は ref のため rule は追跡不能。historyLength は history の内容変化の
    // 意図的な proxy であり、stream 中の content 更新で再計算しないよう deps 追加はしない
    // eslint-disable-next-line @eslint-react/exhaustive-deps
    [historyLength],
  );

  const virtualizer = useVirtualizer({
    count: historyLength,
    getScrollElement: () => stepsDivRef.current,
    estimateSize: (index) => estimateHistoryItemSize(historyRef.current[index]),
    overscan: 10,
  });

  // 仮想化対応の自動スクロール
  const [userHasScrolled, setUserHasScrolled] = useState(false);
  const prevSessionIdRef = useRef(sessionId);
  // 上部固定アンカー: 送信直後のユーザーメッセージの index。
  // 会話のやり取り(ユーザー発言+応答)がビューポートに収まる限り上寄せし、
  // 超えたら末尾追従へ切り替える(ChatGPT 風の見た目)
  const topAnchorIndexRef = useRef<number | null>(null);
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  // セッション切替検知: userHasScrolled をリセット
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      prevSessionIdRef.current = sessionId;
      setUserHasScrolled(false);
      topAnchorIndexRef.current = null;
    }
  }, [sessionId]);

  // 毎レンダリングのペイント前にスクロールを追従（ユーザーが手動でスクロール中を除く）。
  // 送信直後は新しめのやり取りを上部に固定し、応答がビューポート高さを
  // 超えた時点から末尾追従へ切り替える。
  // DOM の scrollTop 書き換えは幽霊高さへ過剰追従して揺れの原因になるため使わない。
  useLayoutEffect(() => {
    const el = stepsDivRef.current;
    if (!el || historyLength === 0) return;
    if (userHasScrolled) return;

    const anchor = topAnchorIndexRef.current;
    if (anchor != null) {
      // getMeasurements は private のため描画済み item から参照する。
      // 未描画ならやり取りはビューポート超とみなしてアンカー解除
      const anchorStart =
        virtualizer.getVirtualItems().find((v) => v.index === anchor)?.start ??
        null;
      if (anchor >= historyLength || anchorStart === null) {
        topAnchorIndexRef.current = null;
      } else if (virtualizer.getTotalSize() - anchorStart <= el.clientHeight) {
        virtualizer.scrollToIndex(anchor, { align: "start" });
        return;
      } else {
        // やり取りがビューポートを超えた → 末尾追従へ切り替え
        topAnchorIndexRef.current = null;
      }
    }
    virtualizer.scrollToIndex(historyLength - 1, { align: "end" });
  });

  useEffect(() => {
    const el = stepsDivRef.current;
    if (!el) return;
    const handleScroll = () => {
      const isAtBottom =
        Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) < 1;
      const anchor = topAnchorIndexRef.current;
      // 上部固定中の programmatic なスクロールはアンカー位置に着地する。
      // これをユーザーのスクロールと誤認しない
      const anchorStart =
        anchor != null
          ? virtualizerRef.current
              .getVirtualItems()
              .find((v) => v.index === anchor)?.start
          : undefined;
      const isAtAnchor =
        anchorStart !== undefined && Math.abs(el.scrollTop - anchorStart) < 0; // 5だと判定が広くスクロールできないことがある
      if (isAtBottom || isAtAnchor) {
        setUserHasScrolled(false);
      } else {
        // ユーザーが手動で離れた: 上部固定を解除し、末尾に戻れば末尾追従再開
        topAnchorIndexRef.current = null;
        setUserHasScrolled(true);
      }
    };
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleScroll);
    };
  }, []);

  useEffect(() => {
    // Cmd + Backspace to delete current step
    const listener = (e: KeyboardEvent) => {
      if (
        e.key === "Backspace" &&
        isMetaEquivalentKeyPressed(e) &&
        !e.shiftKey
      ) {
        void dispatch(cancelStream());
      }
    };
    window.addEventListener("keydown", listener);

    return () => {
      window.removeEventListener("keydown", listener);
    };
    // dispatch は参照安定
  }, [isStreaming, isInEdit, dispatch]);

  const { widget, highlights } = useFindWidget(
    stepsDivRef,
    tabsRef,
    isStreaming,
  );

  const sendInput = useCallback(
    (
      editorState: JSONContent,
      modifiers: InputModifiers,
      index?: number,
      editorToClearOnSend?: Editor,
    ) => {
      const stateSnapshot = reduxStore.getState();
      const latestPendingToolCalls = selectPendingToolCalls(stateSnapshot);
      const latestPendingApplyStates = selectDoneApplyStates(stateSnapshot);
      const isCurrentlyInEdit = stateSnapshot.session.isInEdit;
      const codeToEditSnapshot = stateSnapshot.editModeState.codeToEdit;
      const selectedModelByRole =
        stateSnapshot.config.config.selectedModelByRole;

      // Cancel all pending tool calls
      latestPendingToolCalls.forEach((toolCallState) => {
        dispatch(
          cancelToolCall({
            toolCallId: toolCallState.toolCallId,
          }),
        );
      });

      // Reject all pending apply states
      latestPendingApplyStates.forEach((applyState) => {
        if (applyState.status !== "closed") {
          ideMessenger.post("rejectDiff", applyState);
        }
      });
      const model = isCurrentlyInEdit
        ? (selectedModelByRole.edit ?? selectedModelByRole.chat)
        : selectedModelByRole.chat;

      if (!model) {
        return;
      }

      if (isCurrentlyInEdit && codeToEditSnapshot.length === 0) {
        return;
      }

      if (isCurrentlyInEdit) {
        void dispatch(
          streamEditThunk({
            editorState,
            codeToEdit: codeToEditSnapshot,
          }),
        );
      } else {
        void dispatch(streamResponseThunk({ editorState, modifiers, index }));

        if (editorToClearOnSend) {
          editorToClearOnSend.commands.clearContent();
        }
      }
    },
    [dispatch, ideMessenger, reduxStore],
  );

  const handleMainInputEnter = useCallback(
    (editorState: JSONContent, modifiers: InputModifiers, editor: Editor) => {
      setUserHasScrolled(false);
      if (!isInEdit) {
        // 送信されるユーザーメッセージ(index = 現在の長さ)を上部固定の基準に
        topAnchorIndexRef.current = historyRef.current.length;
      }
      sendInput(editorState, modifiers, undefined, editor);
    },
    [sendInput, isInEdit],
  );

  useWebviewListener(
    "newSession",
    () => {
      // unwrapResult(response) // errors if session creation failed
      mainTextInputRef.current?.focus?.();
    },
    [mainTextInputRef],
  );

  // Handle partial tool call output for streaming updates
  useWebviewListener(
    "toolCallPartialOutput",
    (data) => {
      // Update tool call output in Redux store
      dispatch(
        updateToolCallOutput({
          toolCallId: data.toolCallId,
          contextItems: data.contextItems as ContextItem[],
        }),
      );
    },
    [dispatch],
  );

  const isLastUserInput = useCallback(
    (index: number): boolean => {
      return !historyRef.current
        .slice(index + 1)
        .some((entry) => entry.message.role === "user");
    },
    // historyRef は ref のため rule は追跡不能。historyLength は history の内容変化の
    // 意図的な proxy であり、deps 追加で再作成頻度を上げない
    // eslint-disable-next-line @eslint-react/exhaustive-deps
    [historyLength],
  );

  const renderChatHistoryItem = useCallback(
    (item: ChatHistoryItemWithMessageId, index: number) => {
      const {
        message,
        editorState,
        contextItems,
        appliedRules,
        toolCallStates,
      } = item;

      const isBeforeLatestSummary =
        latestSummaryIndex !== -1 && index < latestSummaryIndex;
      // 入力・ツール群の減光境界は StepContainer の assistant 本文減光と揃える
      // （cutoff 自身も圧縮済みブロックの一部として減光する）
      const isAtOrBeforeLatestSummary =
        latestSummaryIndex !== -1 && index <= latestSummaryIndex;

      if (message.role === "user") {
        const lastUser = isLastUserInput(index);
        return (
          <>
            {/* 入力本文・ルール適用中・コンテキスト一覧をまとめて減光 */}
            <div className={isAtOrBeforeLatestSummary ? "opacity-35" : ""}>
              <ContinueInputBox
                onEnter={(inputEditorState, modifiers) => {
                  // 外側の destructuring `editorState` を shadow しないため、
                  // inputEditorState と呼ぶ。
                  sendInput(inputEditorState, modifiers, index);
                }}
                isLastUserInput={lastUser}
                isMainInput={false}
                editorState={editorState ?? item.message.content}
                contextItems={contextItems}
                appliedRules={appliedRules}
                inputId={message.id}
              />
            </div>
            <ConversationSummary
              item={item}
              index={index}
              latestSummaryIndex={latestSummaryIndex}
            />
          </>
        );
      }

      if (message.role === "tool") {
        // tool 内容は親 assistant の ToolCallDiv が描画するため、
        // summary キャリアとなった場合のみ表示する
        return (
          <ConversationSummary
            item={item}
            index={index}
            latestSummaryIndex={latestSummaryIndex}
          />
        );
      }

      if (message.role === "assistant") {
        return (
          <>
            {/* Always render assistant content through normal path */}
            <div className="thread-message">
              <TimelineItem
                item={item}
                iconElement={
                  <ChatBubbleOvalLeftIcon width="16px" height="16px" />
                }
                open={
                  typeof stepsOpen[index] === "undefined"
                    ? true
                    : stepsOpen[index]
                }
                onToggle={() => {
                  // no-op: 開閉状態は stepsOpen で管理し、この UI では切り替えない
                }}
              >
                <StepContainer
                  index={index}
                  isLast={index === historyLength - 1}
                  item={item}
                  latestSummaryIndex={latestSummaryIndex}
                />
              </TimelineItem>
            </div>

            {toolCallStates && (
              <div className={isAtOrBeforeLatestSummary ? "opacity-35" : ""}>
                <ToolCallDiv
                  toolCallStates={toolCallStates}
                  historyIndex={index}
                />
              </div>
            )}
          </>
        );
      }

      if (message.role === "thinking") {
        const thinkingContent = renderChatMessage(message);
        if (!thinkingContent?.trim()) {
          // 中身が空でも summary キャリアにはなり得る
          return (
            <ConversationSummary
              item={item}
              index={index}
              latestSummaryIndex={latestSummaryIndex}
            />
          );
        }
        return (
          <>
            <div className={isBeforeLatestSummary ? "opacity-50" : ""}>
              <ThinkingBlockPeek
                content={thinkingContent}
                redactedThinking={message.redactedThinking}
                index={index}
                prevItem={index > 0 ? historyRef.current[index - 1] : null}
                inProgress={index === historyLength - 1 && isStreaming}
                signature={message.signature}
              />
            </div>
            <ConversationSummary
              item={item}
              index={index}
              latestSummaryIndex={latestSummaryIndex}
            />
          </>
        );
      }

      // Default case - regular assistant message
      return (
        <div className="thread-message">
          <TimelineItem
            item={item}
            iconElement={<ChatBubbleOvalLeftIcon width="16px" height="16px" />}
            open={
              typeof stepsOpen[index] === "undefined" ? true : stepsOpen[index]
            }
            onToggle={() => {
              // no-op: 開閉状態は stepsOpen で管理し、この UI では切り替えない
            }}
          >
            <StepContainer
              index={index}
              isLast={index === historyLength - 1}
              item={item}
              latestSummaryIndex={latestSummaryIndex}
            />
          </TimelineItem>
        </div>
      );
    },
    [
      sendInput,
      isLastUserInput,
      historyLength,
      stepsOpen,
      isStreaming,
      latestSummaryIndex,
    ],
  );

  const showScrollbar = showChatScrollbar ?? true;

  return (
    <>
      {(showSessionTabs ?? true) && !isInEdit && <TabBar ref={tabsRef} />}
      {widget}

      <StepsDiv
        ref={stepsDivRef}
        className={`pt-2 ${showScrollbar ? "thin-scrollbar" : "no-scrollbar"} ${history.length > 0 ? "min-h-0 flex-1 overflow-y-scroll" : "shrink-0"}`}
      >
        <DeprecationBanner dismissable={true} />
        {highlights}
        <div
          style={{
            height: virtualizer.getTotalSize(),
            width: "100%",
            position: "relative",
          }}
        >
          {(virtualizer.getVirtualItems().length > 0
            ? virtualizer.getVirtualItems().map((v) => ({
                index: v.index,
                style: {
                  position: "absolute" as const,
                  top: v.start,
                  left: 0,
                  width: "100%",
                },
                measureRef: virtualizer.measureElement,
              }))
            : history.map((_, i) => ({
                index: i,
                style: { position: "relative" as const, width: "100%" },
                measureRef: undefined,
              }))
          ).map((virtualItem) => {
            const item = history[virtualItem.index];
            return (
              <div
                key={item.message.id}
                data-index={virtualItem.index}
                ref={virtualItem.measureRef}
                style={virtualItem.style}
              >
                <ErrorBoundary
                  FallbackComponent={fallbackRender}
                  onReset={() => {
                    dispatch(newSession());
                  }}
                >
                  {renderChatHistoryItem(item, virtualItem.index)}
                </ErrorBoundary>
                {virtualItem.index === historyLength - 1 && (
                  <InlineErrorMessage />
                )}
              </div>
            );
          })}
        </div>
      </StepsDiv>
      <div className={"relative shrink-0"}>
        <ContinueInputBox
          isMainInput
          isLastUserInput={false}
          onEnter={handleMainInputEnter}
          inputId={MAIN_EDITOR_INPUT_ID}
        />

        <div
          style={{
            pointerEvents: isStreaming ? "none" : "auto",
          }}
        >
          <div className="flex flex-row items-center justify-between pr-2 pb-1 pl-0.5">
            <div className="xs:inline hidden">
              {history.length === 0 && lastSessionId && !isInEdit && (
                <NewSessionButton
                  onClick={() => {
                    void dispatch(loadLastSession());
                  }}
                  className="flex items-center gap-2"
                >
                  <ArrowLeftIcon className="h-3 w-3" />
                  <span className="">最後のセッション</span>
                </NewSessionButton>
              )}
            </div>
          </div>
          <FatalErrorIndicator />
          {!hasDismissedExploreDialog && <ExploreDialogWatcher />}
          {history.length === 0 && (
            <EmptyChatBody showOnboardingCard={onboardingCard.show} />
          )}
        </div>
      </div>
    </>
  );
}
