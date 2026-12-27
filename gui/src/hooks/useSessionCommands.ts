import type { ChatHistoryItem } from "core";
import type { CommandSummary } from "core/util/commandSummary";
import { useMemo } from "react";
import { useAppSelector } from "../redux/hooks";
import { sessionRows } from "../util/commandRows";
import { useAllCommands } from "../util/commandsStore";
import { useNow } from "./useNow";

/** The ids of the tool calls the history made, as one string that changes only when they do. */
function toolCallIdKey(history: readonly ChatHistoryItem[]): string {
  const ids: string[] = [];
  for (const item of history) {
    if (item.message.role !== "assistant") continue;
    for (const call of item.message.toolCalls ?? []) {
      if (call.id) ids.push(call.id);
    }
  }
  return ids.join("\n");
}

/** This session's background commands, running first, and the tool calls they came from. */
export function useSessionCommands(): CommandSummary[] {
  const key = useAppSelector((s) => toolCallIdKey(s.session.history));
  const all = useAllCommands();
  const now = useNow();
  return useMemo(
    () => sessionRows(all, new Set(key ? key.split("\n") : []), now),
    [all, key, now],
  );
}
