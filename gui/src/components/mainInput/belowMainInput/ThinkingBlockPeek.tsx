// src/components/ThinkingBlockPeek.tsx
import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { ChevronUpIcon } from "@heroicons/react/24/solid";
import { ChatHistoryItem } from "core";
import {
  resolveThinkingDisplay,
  thinkingDefaultOpen,
} from "core/util/thinkingDisplay";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import styled from "styled-components";

import { useKeptOpenState } from "../../../hooks/useKeptOpenState";
import { useAppSelector } from "../../../redux/hooks";
import { thinkingPreview } from "../../../util/thinkingPreview";
import { announce } from "../../a11y/announcer";
import { AnimatedEllipsis } from "../../AnimatedEllipsis";
import StyledMarkdownPreview from "../../StyledMarkdownPreview";
import { Button } from "../../ui";

const MarkdownWrapper = styled.div`
  & > div > *:first-child {
    margin-top: 0 !important;
  }
`;

/** How close to the bottom (px) still counts as following the stream. */
const FOLLOW_SLACK_PX = 24;

interface ThinkingBlockPeekProps {
  content: string;
  redactedThinking?: string;
  index: number;
  prevItem: ChatHistoryItem | null;
  inProgress?: boolean;
  signature?: string;
  tokens?: number;
  /** When the thinking started and ended (ms), if the caller knows. */
  startAt?: number;
  endAt?: number;
  /**
   * The newest thought in the conversation: it stays open until the next
   * thought or the person's next message replaces it (latestThought.ts).
   */
  isLatest?: boolean;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * The model's thinking. With `ui.thinkingDisplay: "live"` (the default) it is
 * open while it streams and follows the newest text (unless the person
 * scrolls up to read). It then stays open for as long as it is the latest
 * thought, and folds to one line, "Thought for 4.2s" and its first words,
 * which opens it again, once the next thought or the person's next message
 * replaces it. `collapsed` keeps it folded, `expanded` keeps it open
 * (core/util/thinkingDisplay.ts). Toggling it by hand wins over every mode
 * for this block. The text is not a live region, so a screen reader is not
 * read every token; the end of the thinking is announced once.
 */
function ThinkingBlockPeek({
  content,
  redactedThinking,
  index,
  prevItem,
  inProgress,
  tokens,
  startAt,
  endAt,
  isLatest,
}: ThinkingBlockPeekProps) {
  const mode = useAppSelector((state) =>
    resolveThinkingDisplay(state.config.config.ui),
  );
  // Until the person chooses, the mode decides
  const [open, setOpen] = useKeptOpenState(
    "thinking",
    thinkingDefaultOpen(mode, !!inProgress, !!isLatest),
  );

  const startedRef = useRef<number | null>(inProgress ? Date.now() : null);
  const [measured, setMeasured] = useState<number | null>(null);
  useEffect(() => {
    if (inProgress) {
      startedRef.current ??= Date.now();
      setMeasured(null);
    } else if (startedRef.current !== null) {
      const ms = Date.now() - startedRef.current;
      setMeasured(ms);
      startedRef.current = null;
      // Only a block seen thinking says it finished; a loaded one is history
      announce(
        `Thought for ${formatSeconds(endAt !== undefined && startAt !== undefined ? endAt - startAt : ms)}`,
      );
    }
  }, [inProgress]);
  const elapsedMs =
    startAt !== undefined && endAt !== undefined ? endAt - startAt : measured;

  // Follow the newest text while it streams, unless scrolled away from it
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !open || !inProgress || !followRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [content, open, inProgress]);

  const duplicateRedactedThinkingBlock =
    prevItem &&
    prevItem.message.role === "thinking" &&
    redactedThinking &&
    prevItem.message.redactedThinking;

  if (duplicateRedactedThinkingBlock) return null;

  const label = inProgress ? (
    <span>
      {redactedThinking ? "Redacted Thinking" : "Thinking"}
      <AnimatedEllipsis />
    </span>
  ) : redactedThinking ? (
    "Redacted Thinking"
  ) : (
    "Thought" +
    (elapsedMs !== null && elapsedMs >= 0
      ? ` for ${formatSeconds(elapsedMs)}`
      : "") +
    (tokens ? ` (${tokens} tokens)` : "")
  );
  // Folded and done: the first words say what the thinking was about
  const preview =
    !open && !inProgress && !redactedThinking ? thinkingPreview(content) : "";

  const contentId = `thinking-block-content-${index}`;

  return (
    <div className="thread-message">
      <div className="mt-1 flex flex-col px-4">
        <div>
          <Button
            variant="outline"
            className="m-0 mb-2 flex max-w-full min-w-0 flex-0 cursor-pointer flex-row items-center gap-1.5 rounded-full border-[0.5px] border-solid border-border px-3 text-xs text-description transition-colors duration-200 ease-in-out hover:brightness-125"
            data-testid="thinking-block-peek"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setOpen(!open)}
          >
            {label}
            {preview && (
              <span
                className="min-w-0 truncate opacity-75"
                data-testid="thinking-block-preview"
              >
                {"· "}
                {preview}
              </span>
            )}
            {open ? (
              <ChevronUpIcon className="h-3 w-3 shrink-0" />
            ) : (
              <ChevronDownIcon className="h-3 w-3 shrink-0" />
            )}
          </Button>
        </div>
        <div
          id={contentId}
          ref={scrollRef}
          data-testid="thinking-block-content"
          hidden={!open}
          onScroll={(e) => {
            const el = e.currentTarget;
            followRef.current =
              el.scrollHeight - el.scrollTop - el.clientHeight <=
              FOLLOW_SLACK_PX;
          }}
          // Live thinking keeps a short window with the newest lines in
          // view, so it does not push the answer off the screen
          className={`mb-2 ${inProgress ? "max-h-[min(40vh,20rem)]" : "max-h-[50vh]"} overflow-y-auto border-0 border-l-2 border-solid border-border pl-3 text-description`}
        >
          {redactedThinking ? (
            <div className="text-xs italic">
              Thinking content redacted due to safety reasons.
            </div>
          ) : (
            <MarkdownWrapper>
              <StyledMarkdownPreview
                isRenderingInStepContainer
                source={content}
                itemIndex={index}
              />
            </MarkdownWrapper>
          )}
        </div>
      </div>
    </div>
  );
}

// Older turns' blocks keep their props while the newest reply streams
export default memo(ThinkingBlockPeek);
