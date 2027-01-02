import type { ChatHistoryItem, RuleWithSource } from "core/index.js";
import { thinkingCutAfterCompaction } from "core/tools/toolListHold.js";
import { withLoopPlanBlock } from "core/util/loopMode.js";
import { renderChatMessage } from "core/util/messageContent.js";
import {
  pinnedConstraintBlock,
  rulesForPin,
} from "core/util/pinnedConstraints.js";

import {
  getSessionLoop,
  isMainHistory,
  loopPlanBlockForRequest,
  loopRequestHistory,
} from "../loop/loopSession.js";
import { services } from "../services/index.js";
import { updateSessionLoop } from "../session.js";
import {
  appliesToEveryTurn,
  loadMarkdownRulesWithMetadata,
} from "../systemMessage.js";
import { withoutReasoningBefore } from "../tools/toolListHold.js";

import { checkpointIndex, userTurnsIn } from "./checkpoint.js";

/**
 * What a request is built from after a compaction (static survival). A
 * compaction keeps the whole history and puts its summary in before the
 * verbatim tail (compaction.ts); the request starts at the newest summary,
 * the checkpoint, and everything that was sent once keeps being sent:
 *
 *  - the system message and the tools, which are built for every request;
 *  - the environment block and the notices: `userTurnBase` numbers the user
 *    turns of the whole history, so a notice stays on its message whatever
 *    was summarised before it, and the change notices and the last date of
 *    the summarised turns ride with the first message (environmentContext.ts);
 *  - a short first request, quoted in every summary;
 *  - a Loop item's prompt and plan block: when the summary covers the run's
 *    prompt they go on the summary message, so the run keeps its item.
 */

/** The summary message with the run's prompt and plan block after it. */
function withRunPrompt(
  summary: ChatHistoryItem,
  prompt: ChatHistoryItem | undefined,
  block: string,
): ChatHistoryItem {
  if (!prompt) return summary;
  const text = renderChatMessage({
    role: "user",
    content: withLoopPlanBlock(prompt.message.content, block),
  });
  return {
    ...summary,
    cachePin: true,
    message: {
      role: "user",
      content: `${renderChatMessage(summary.message)}\n\n${text}`,
    },
  };
}

export interface SentHistory {
  history: ChatHistoryItem[];
  /** The person's turns before `history`'s first item. */
  userTurnBase: number;
}

/**
 * After a compaction the sliced history no longer holds the summarised user
 * turns, so standing constraints from those turns would be dropped. The pin
 * is built from the full saved history and put on the summary message.
 */
function cliRulesForPin(): RuleWithSource[] {
  const markdown = loadMarkdownRulesWithMetadata().map((rule) => ({
    ...rule,
    source: "colocated-markdown" as const,
    alwaysApply: true,
  }));
  const config = (services.config?.getState?.()?.config?.rules ?? [])
    .map((rule: unknown) => {
      if (typeof rule === "string") {
        return { rule, alwaysApply: true, source: "rules-block" as const };
      }
      if (!rule || typeof rule !== "object") return undefined;
      const item = rule as {
        rule?: string;
        name?: string;
        alwaysApply?: boolean;
        globs?: unknown;
        regex?: unknown;
      };
      if (!item.rule || !appliesToEveryTurn(item)) return undefined;
      return {
        rule: item.rule,
        name: item.name,
        alwaysApply: true,
        source: "rules-block" as const,
      };
    })
    .filter((rule): rule is NonNullable<typeof rule> => !!rule);
  return [...markdown, ...config];
}

function withPinnedConstraints(
  sent: ChatHistoryItem[],
  all: ChatHistoryItem[],
  systemMessage?: string,
): ChatHistoryItem[] {
  if (!sent.length || sent[0].conversationSummary === undefined) return sent;
  const pinRules = rulesForPin(cliRulesForPin()).filter((rule) => {
    const text = rule.rule?.trim();
    return !!text && !(systemMessage ?? "").includes(text);
  });
  const pin = pinnedConstraintBlock({ history: all, rules: pinRules });
  if (!pin) return sent;
  const first = sent[0];
  const text = renderChatMessage(first.message);
  if (text.includes(pin)) return sent;
  return [
    {
      ...first,
      message: {
        ...first.message,
        role: "user",
        content: `${text}\n\n${pin}`,
      },
    },
    ...sent.slice(1),
  ];
}

/** The history the request sends, and where its user turns are counted from. */
export function sentHistory(
  all: ChatHistoryItem[],
  isCompacting = false,
  /** The model the request goes to, for its reasoning (below) */
  modelId?: string,
  systemMessage?: string,
): SentHistory {
  const at = checkpointIndex(all);
  // Reasoning in the turns a compaction kept was signed with the summarised
  // turns in front of it: on a model with the prefix check it is a 400 to
  // send it after the summary (core thinkingCutAfterCompaction, as the IDE)
  const history = withoutReasoningBefore(
    all,
    thinkingCutAfterCompaction({
      modelId,
      summaryIndex: at,
      historyLengthAtCompaction: all[at]?.conversationSummaryHistoryLength,
    }),
  );
  const loop = getSessionLoop();
  const runs = !!loop?.current && isMainHistory(isCompacting);
  const start = runs
    ? Math.min(loop!.current!.historyIndex, history.length)
    : 0;
  const before = (n: number) => userTurnsIn(history.slice(0, n));

  if (runs && at >= start) {
    // The summary covers the run's prompt: it carries the prompt and the
    // plan block, and the run goes on from the checkpoint
    const block = loopPlanBlockForRequest(isCompacting);
    return {
      history: withPinnedConstraints(
        [
          withRunPrompt(history[at], history[start], block),
          ...history.slice(at + 1),
        ],
        all,
        systemMessage,
      ),
      userTurnBase: before(at),
    };
  }
  const looped = runs ? loopRequestHistory(history, isCompacting) : history;
  if (runs && loop!.freshContext !== false) {
    return { history: looped, userTurnBase: before(start) };
  }
  if (at < 0) return { history: looped, userTurnBase: 0 };
  return {
    history: withPinnedConstraints(looped.slice(at), all, systemMessage),
    userTurnBase: before(at),
  };
}

/**
 * A compaction put its summary in at `at`: a Loop run whose prompt is there
 * or later moves on by one, so it keeps its prompt. Only the main session's
 * loop: a subagent's history is not the one the loop runs in.
 */
export function rebaseLoopRun(at: number): void {
  const loop = getSessionLoop();
  if (!loop?.current || !isMainHistory(false)) return;
  if (loop.current.historyIndex < at) return;
  updateSessionLoop({
    ...loop,
    current: { ...loop.current, historyIndex: loop.current.historyIndex + 1 },
  });
}
