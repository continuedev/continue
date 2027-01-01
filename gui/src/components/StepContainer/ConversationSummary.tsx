import { TrashIcon } from "@heroicons/react/24/outline";
import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/24/solid";
import { ChatHistoryItem } from "core";
import { useContext } from "react";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useKeptOpenState } from "../../hooks/useKeptOpenState";
import { useSecondTick } from "../../hooks/useSecondTick";
import { useAppSelector } from "../../redux/hooks";
import {
  abortCompactionRequest,
  useDeleteCompaction,
} from "../../util/compactConversation";
import { AnimatedEllipsis } from "../AnimatedEllipsis";
import HeaderButtonWithToolTip from "../gui/HeaderButtonWithToolTip";
import StyledMarkdownPreview from "../StyledMarkdownPreview";
import { compactionStatusText } from "./compactionStatus";

interface ConversationSummaryProps {
  item: ChatHistoryItem;
  index: number;
}

export default function ConversationSummary(props: ConversationSummaryProps) {
  const [open, setOpen] = useKeptOpenState("summary", true);
  const progress = useAppSelector(
    (state) => state.session.compactionLoading[props.index],
  );
  const isLoading = !!progress;
  const now = useSecondTick(isLoading);
  const deleteCompaction = useDeleteCompaction();
  const ideMessenger = useContext(IdeMessengerContext);

  if (!props.item.conversationSummary && !isLoading) {
    return null;
  }

  // Loading state - much simpler
  if (progress) {
    return (
      <div className="mx-1.5 mt-2 mb-4">
        <div className="rounded-md bg-vsc-input-background shadow-xs">
          <div className="flex items-center justify-start px-3 py-2 text-xs text-description">
            <span data-testid="compaction-status">
              {compactionStatusText(progress, now)}
            </span>
            <AnimatedEllipsis />
            {progress.requestId && (
              <button
                type="button"
                data-testid="compaction-stop"
                className="ml-auto cursor-pointer border-0 bg-transparent p-0 text-xs text-description hover:text-foreground"
                onClick={() =>
                  abortCompactionRequest(ideMessenger, progress.requestId!)
                }
              >
                Stop
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Normal state with content
  return (
    <div className="mx-1.5 mt-2 mb-4">
      <div className="rounded-md bg-vsc-input-background shadow-xs">
        <div
          className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs text-description transition-colors duration-200 hover:brightness-105"
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronUpIcon className="h-3 w-3" />
          ) : (
            <ChevronDownIcon className="h-3 w-3" />
          )}
          <span className="flex-1">Conversation Summary</span>
          <HeaderButtonWithToolTip
            text="Delete summary"
            onClick={(e) => {
              e.stopPropagation();
              deleteCompaction(props.index);
            }}
          >
            <TrashIcon className="h-3 w-3 text-description-muted" />
          </HeaderButtonWithToolTip>
        </div>
        {open && (
          <>
            <div className="border-0 border-t border-solid border-border"></div>
            <div className="max-h-[400px] overflow-y-auto px-3 pt-2 pb-3">
              <StyledMarkdownPreview
                isRenderingInStepContainer
                source={props.item.conversationSummary}
                itemIndex={props.index}
                useParentBackgroundColor
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
