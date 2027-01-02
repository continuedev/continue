import { projectAgents } from "core/agents/project";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "react-redux";
import {
  loopWorkerItemId,
  subagentToolCallId,
} from "../components/BackgroundMode/agentsPanelModel";
import { useAppSelector } from "../redux/hooks";
import { agentNodesOf } from "../redux/selectors/selectAgents";
import { selectLiveRuntimeIds, selectRuntime } from "../redux/sessions/scope";
import {
  selectLiveStatus,
  selectSessionControls,
  shownTitle,
} from "../redux/sessions/sessionView";
import type { RootState } from "../redux/store";
import {
  backgroundTasks,
  type AgentTaskInput,
  type BackgroundTask,
  type ChatTaskInput,
} from "../util/backgroundTasks";
import { useWindowCommands } from "../util/commandsStore";
import {
  isSubagentRunLive,
  subscribeSubagentRuns,
} from "../util/subagents/registry";
import { useNow } from "./useNow";

function agentLive(agent: AgentTaskInput["agent"]): boolean {
  const toolCallId = subagentToolCallId(agent);
  if (toolCallId) return isSubagentRunLive(toolCallId);
  // A wave is written to the loop before each worker registers, and Loop
  // workers have no listener. A listed worker is one this window started:
  // after a reload the loop comes back stopped and `parallel` is gone.
  // Stop still checks the registry, and ends only that session's worker.
  return !!loopWorkerItemId(agent);
}

function tasksOf(
  state: RootState,
  commands: ReturnType<typeof useWindowCommands>,
  now: number,
): BackgroundTask[] {
  const shownId = state.session.id;
  const modelsByRole = state.config.config.modelsByRole;
  const chats: ChatTaskInput[] = [];
  const agents: AgentTaskInput[] = [];
  for (const id of selectLiveRuntimeIds(state)) {
    const rt = selectRuntime(state, id);
    if (!rt) continue;
    const chatTitle = shownTitle(rt);
    const status = selectLiveStatus(state, id) ?? "new";
    chats.push({
      sessionId: id,
      title: chatTitle,
      status,
      canStop: selectSessionControls(state, id).stop,
    });
    const nodes = agentNodesOf(id, rt.history, rt.loop, modelsByRole);
    if (nodes.length === 0) continue;
    for (const agent of projectAgents(nodes).nodes) {
      if (agent.kind === "main") continue;
      agents.push({
        sessionId: id,
        chatTitle,
        agent,
        live: agentLive(agent),
      });
    }
  }
  return backgroundTasks({ shownId, chats, agents, commands, now });
}

/**
 * Every background task of this window: parked chats that are still going,
 * subagents, Loop workers and background commands, each with the chat that
 * owns it.
 */
export function useBackgroundTasks(): BackgroundTask[] {
  const commands = useWindowCommands();
  const now = useNow();
  const store = useStore<RootState>();
  const session = useAppSelector((s) => s.session);
  const runtimes = useAppSelector((s) => s.runtimes);
  const modelsByRole = useAppSelector((s) => s.config.config.modelsByRole);
  // Stop for a subagent depends on the live registry, which is not in Redux
  const [liveGen, setLiveGen] = useState(0);
  useEffect(() => subscribeSubagentRuns(() => setLiveGen((n) => n + 1)), []);
  return useMemo(
    () => tasksOf(store.getState(), commands, now),
    [session, runtimes, modelsByRole, commands, now, store, liveGen],
  );
}
