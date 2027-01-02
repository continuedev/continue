import { createSelector } from "@reduxjs/toolkit";
import { projectAgents, type AgentsSnapshot } from "core/agents/project";
import {
  loopWorkerToNode,
  mainAgentId,
  subagentRunToNode,
} from "core/agents/fromRuns";
import type { AgentNode } from "core/agents/types";
import { bedrockExpectedModelId } from "core/llm/utils/calculateRequestCost";
import { costMarkOf, costSince } from "core/util/loopCost";
import type { RootState } from "../store";

const MAIN_ROLE = "session";

type ModelsByRole = RootState["config"]["config"]["modelsByRole"];

/**
 * The agent map of one session, shown or parked: the run on each subagent
 * tool call and the loop's parallel workers. Only names, states and numbers
 * are read (core/agents/fromRuns.ts), so the prompt, the answer and the
 * tool-call summaries of a run never reach the tree.
 */
export function agentNodesOf(
  sessionId: string,
  history: RootState["session"]["history"],
  loop: RootState["session"]["loop"],
  modelsByRole: ModelsByRole,
): AgentNode[] {
  // A run names its model by title; the price table needs provider and id.
  const pricedOf = (title: string | undefined) => {
    if (!title) return undefined;
    for (const models of Object.values(modelsByRole)) {
      const m = models.find((candidate) => candidate.title === title);
      if (m) {
        return {
          provider: m.provider,
          model: m.model,
          sentModelId: bedrockExpectedModelId(m),
        };
      }
    }
    return undefined;
  };
  const rootId = mainAgentId(sessionId);
  const nodes: AgentNode[] = [];
  for (const item of history) {
    for (const call of item.toolCallStates ?? []) {
      if (!call.subagent) continue;
      nodes.push(
        subagentRunToNode(call.subagent, {
          toolCallId: call.toolCallId,
          rootId,
          parentId: rootId,
          priced: pricedOf(call.subagent.model),
        }),
      );
    }
  }
  for (const run of loop?.parallel ?? []) {
    const model = loop?.items.find((i) => i.id === run.itemId)?.model?.title;
    nodes.push(loopWorkerToNode(run, { rootId, parentId: rootId, model }));
  }
  if (nodes.length === 0) return [];
  return [
    {
      id: rootId,
      rootId,
      kind: "main",
      role: MAIN_ROLE,
      state: "running",
    },
    ...nodes,
  ];
}

/**
 * The agent map for this window, built from what the session already keeps:
 * the run on each subagent tool call and the loop's parallel workers. Only
 * names, states and numbers are read (core/agents/fromRuns.ts), so the
 * prompt, the answer and the tool-call summaries of a run never reach the
 * tree. Nothing is stored: it is recomputed when the history changes.
 */
export const selectAgentNodes = createSelector(
  [
    (s: RootState) => s.session.id,
    (s: RootState) => s.session.history,
    (s: RootState) => s.session.loop,
    (s: RootState) => s.config.config.modelsByRole,
  ],
  agentNodesOf,
);

/** The nodes projected through the allow-list, with the session's cost. */
export const selectAgentsSnapshot = createSelector(
  [selectAgentNodes, (s: RootState) => s.session.usage],
  (nodes, usage): AgentsSnapshot =>
    projectAgents(nodes, {
      // The session total holds the subagents' spend, so the main node's own
      // share is what is left; a model without a price makes it unknown.
      sessionCostUsd: costSince({}, costMarkOf(usage)).amount,
    }),
);
