import type { CommandSummary } from "core/util/commandSummary";
import { useMemo } from "react";
import { sessionRows } from "../util/commandRows";
import { useAllCommands } from "../util/commandsStore";
import { useNow } from "./useNow";

/** This session's background commands, running first, including a subagent's. */
export function useSessionCommands(): CommandSummary[] {
  const all = useAllCommands();
  const now = useNow();
  return useMemo(() => sessionRows(all, now), [all, now]);
}
