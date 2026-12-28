import { ChatHistoryItem } from "core";
import { renderChatMessage, stripImages } from "core/util/messageContent";
import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { useAppSelector } from "../../redux/hooks";
import { selectUIConfig } from "../../redux/slices/configSlice";
import { deleteMessage } from "../../redux/slices/sessionSlice";
import { isLatestThought } from "../../util/latestThought";
import ThinkingBlockPeek from "../mainInput/belowMainInput/ThinkingBlockPeek";
import StyledMarkdownPreview from "../StyledMarkdownPreview";
import ConversationSummary from "./ConversationSummary";
import { MessageTime } from "./MessageTime";
import ResponseActions from "./ResponseActions";
import ThinkingIndicator from "./ThinkingIndicator";
import { TurnModelLine } from "./TurnModelLine";

interface StepContainerProps {
  item: ChatHistoryItem;
  index: number;
  isLast: boolean;
  latestSummaryIndex?: number;
}

export default function StepContainer(props: StepContainerProps) {
  const dispatch = useDispatch();
  const [isTruncated, setIsTruncated] = useState(false);
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const uiConfig = useAppSelector(selectUIConfig);

  // Calculate dimming and indicator state based on latest summary index
  const latestSummaryIndex = props.latestSummaryIndex ?? -1;
  const isBeforeLatestSummary =
    latestSummaryIndex !== -1 && props.index <= latestSummaryIndex;
  const isLatestSummary =
    latestSummaryIndex !== -1 && props.index === latestSummaryIndex;

  const historyItemAfterThis = useAppSelector(
    (state) => state.session.history[props.index + 1],
  );
  // The newest thought stays open until something newer replaces it
  const isLatestThoughtHere = useAppSelector((state) =>
    isLatestThought(state.session.history, props.index),
  );
  const showResponseActions =
    (props.isLast || historyItemAfterThis?.message.role === "user") &&
    !(props.isLast && (isStreaming || props.item.toolCallStates));

  useEffect(() => {
    if (!isStreaming) {
      const content = renderChatMessage(props.item.message).trim();
      const endingPunctuation = [".", "?", "!", "```", ":"];

      // If not ending in punctuation or emoji, we assume the response got truncated
      if (
        content.trim() !== "" &&
        !(
          endingPunctuation.some((p) => content.endsWith(p)) ||
          /\p{Emoji}/u.test(content.slice(-2))
        )
      ) {
        setIsTruncated(true);
      } else {
        setIsTruncated(false);
      }
    }
  }, [props.item.message.content, isStreaming]);

  function onDelete() {
    dispatch(deleteMessage(props.index));
  }

  function onContinueGeneration() {
    window.postMessage(
      {
        messageType: "userInput",
        data: {
          input: "Continue your response exactly where you left off:",
        },
      },
      "*",
    );
  }

  return (
    <div>
      <div
        className={`bg-background p-1 px-1.5 ${isBeforeLatestSummary ? "opacity-35" : ""}`}
      >
        {renderChatMessage(props.item.message).trim() && (
          <MessageTime
            at={props.item.createdAt}
            className="block px-1 text-right"
          />
        )}
        {/* Thinking from <think> tags is not in the message text, so it is
            shown with raw markdown too */}
        {props.item.reasoning?.text?.trim() && (
          <ThinkingBlockPeek
            content={props.item.reasoning.text}
            index={props.index}
            prevItem={props.index > 0 ? props.item : null}
            // Only the reply streaming now thinks: a saved turn without an
            // end time is finished, not live
            inProgress={
              !props.item.reasoning?.endAt && props.isLast && isStreaming
            }
            startAt={props.item.reasoning.startAt}
            endAt={props.item.reasoning.endAt}
            isLatest={isLatestThoughtHere}
          />
        )}
        {uiConfig?.displayRawMarkdown ? (
          <pre className="max-w-full overflow-x-auto p-4 text-2xs break-words whitespace-pre-wrap">
            {renderChatMessage(props.item.message)}
          </pre>
        ) : (
          <StyledMarkdownPreview
            isRenderingInStepContainer
            source={stripImages(props.item.message.content)}
            itemIndex={props.index}
          />
        )}
        {props.isLast && <ThinkingIndicator historyItem={props.item} />}
        {props.item.textToolCallNotRun && (
          <div
            role="note"
            data-testid="text-tool-call-not-run"
            className="px-1 py-1 text-xs text-warning"
          >
            This reply wrote a tool call as text, so nothing ran. Ask in other
            words, or use a model that makes tool calls.
          </div>
        )}
      </div>

      {showResponseActions && (
        <div
          className={`mt-2 min-h-7 transition-opacity duration-300 ease-in-out ${isBeforeLatestSummary || isStreaming ? "opacity-35" : ""} ${isStreaming && "pointer-events-none cursor-not-allowed"}`}
        >
          <TurnModelLine item={props.item} />
          <ResponseActions
            isTruncated={isTruncated}
            onDelete={onDelete}
            onContinueGeneration={onContinueGeneration}
            index={props.index}
            item={props.item}
            isLast={props.isLast}
          />
        </div>
      )}

      {/* Show compaction indicator for the latest summary */}
      {isLatestSummary && (
        <div className="mx-1.5 my-5">
          <div className="flex items-center">
            <div className="flex-1 border-t border-solid border-border"></div>
            <span className="mx-3 text-xs text-description">
              Previous Conversation Compacted
            </span>
            <div className="flex-1 border-t border-solid border-border"></div>
          </div>
        </div>
      )}

      {/* ConversationSummary is outside the dimmed container so it's always at full opacity */}
      <ConversationSummary item={props.item} index={props.index} />
    </div>
  );
}
