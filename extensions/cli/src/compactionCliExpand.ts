import type { ChatHistoryItem, ToolCallState } from "core/index.js";
import { withReadNotesAsFull } from "core/tools/readDedupWindow.js";
import type { CompactionPlan } from "core/util/compactionPlan.js";

export interface ExpandedPlanHistory {
  history: ChatHistoryItem[];
  /** Expanded index -> native index */
  nativeOf: number[];
  /** Native index -> first expanded index */
  expandedOf: number[];
}

function alreadyFollowedByToolItems(
  history: readonly ChatHistoryItem[],
  at: number,
): boolean {
  const ids = new Set(
    (history[at].toolCallStates ?? [])
      .map((state) => state.toolCallId)
      .filter(Boolean),
  );
  if (!ids.size) return false;
  for (let i = at + 1; i < history.length; i++) {
    const role = history[i].message.role;
    if (role === "thinking") continue;
    if (role !== "tool") return false;
    const message = history[i].message;
    const id = message.role === "tool" ? message.toolCallId : undefined;
    if (id && ids.has(id)) return true;
  }
  return false;
}

function assistantForPlan(item: ChatHistoryItem): ChatHistoryItem {
  const full = withReadNotesAsFull(item);
  const toolCalls =
    full.message.role === "assistant" && full.message.toolCalls?.length
      ? full.message.toolCalls
      : (full.toolCallStates ?? []).map((state) => state.toolCall);
  const { toolCallStates: _drop, ...rest } = full;
  return {
    ...rest,
    message:
      full.message.role === "assistant"
        ? { ...full.message, toolCalls }
        : full.message,
  };
}

function syntheticTool(state: ToolCallState): ChatHistoryItem {
  const output = state.output ?? [];
  return {
    message: {
      role: "tool",
      content: output.length
        ? output.map((part) => part.content).join("\n")
        : "Tool cancelled",
      toolCallId: state.toolCallId,
    },
    contextItems: [],
  };
}

/** Native CLI history, with tool results lifted into planner tool messages. */
export function expandCliHistoryForPlan(
  history: readonly ChatHistoryItem[],
): ExpandedPlanHistory {
  const expanded: ChatHistoryItem[] = [];
  const nativeOf: number[] = [];
  const expandedOf: number[] = [];
  for (let i = 0; i < history.length; i++) {
    expandedOf[i] = expanded.length;
    const item = history[i];
    if (
      item.toolCallStates?.length &&
      !alreadyFollowedByToolItems(history, i)
    ) {
      expanded.push(assistantForPlan(item));
      nativeOf.push(i);
      for (const state of item.toolCallStates) {
        expanded.push(syntheticTool(state));
        nativeOf.push(i);
      }
      continue;
    }
    expanded.push(withReadNotesAsFull(item));
    nativeOf.push(i);
  }
  return { history: expanded, nativeOf, expandedOf };
}

export function nativeIndex(
  expandedIndex: number,
  expanded: ExpandedPlanHistory,
  nativeLength: number,
): number {
  if (expandedIndex >= expanded.history.length) return nativeLength;
  return expanded.nativeOf[expandedIndex] ?? nativeLength;
}

export function mapPlanToNative(
  plan: CompactionPlan,
  expanded: ExpandedPlanHistory,
  nativeLength: number,
): CompactionPlan {
  return {
    ...plan,
    spanStart: nativeIndex(plan.spanStart, expanded, nativeLength),
    spanEnd: nativeIndex(plan.spanEnd, expanded, nativeLength),
    ...(plan.quoteFirstUser !== undefined && {
      quoteFirstUser: nativeIndex(plan.quoteFirstUser, expanded, nativeLength),
    }),
  };
}
