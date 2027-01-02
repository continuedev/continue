import { describe, expect, it } from "vitest";
import type { RootState } from "../store";
import { agentNodesOf, selectAgentNodes } from "./selectAgents";

// Only the three slices the selector reads; the rest of the store is irrelevant here.
function stateWith(
  models: Array<{ title: string; provider: string; model: string }>,
  runModel?: string,
) {
  return {
    session: {
      id: "s1",
      history: [
        {
          toolCallStates: [
            {
              toolCallId: "tc1",
              subagent: {
                agent: "explore",
                ...(runModel ? { model: runModel } : {}),
                prompt: "p",
                status: "completed",
                toolCalls: [],
                text: "t",
                usage: { inputTokens: 1000, outputTokens: 1000 },
              },
            },
          ],
        },
      ],
      loop: undefined,
    },
    config: { config: { modelsByRole: { chat: models } } },
  } as unknown as RootState;
}

const haiku = {
  title: "Claude Haiku 5.5 (Bedrock)",
  provider: "bedrock",
  model: "anthropic.claude-haiku-5-5",
};

describe("selectAgentNodes: a subagent's cost", () => {
  it("is priced when its model title is a configured model", () => {
    const sub = selectAgentNodes(stateWith([haiku], haiku.title)).find(
      (n) => n.id === "sub-tc1",
    );
    expect(typeof sub?.costUsd).toBe("number");
    expect(sub?.costUsd).toBeGreaterThan(0);
  });

  it("stays unknown when the title is not a configured model, never zero", () => {
    const sub = selectAgentNodes(stateWith([haiku], "Some Other Model")).find(
      (n) => n.id === "sub-tc1",
    );
    expect(sub?.costUsd).toBeUndefined();
  });

  it("stays unknown when the run names no model", () => {
    const sub = selectAgentNodes(stateWith([haiku])).find(
      (n) => n.id === "sub-tc1",
    );
    expect(sub?.costUsd).toBeUndefined();
  });

  it("finds the model under any role, not only chat", () => {
    const state = stateWith([], haiku.title);
    (state.config.config.modelsByRole as Record<string, unknown>).subagent = [
      haiku,
    ];
    const sub = selectAgentNodes(state).find((n) => n.id === "sub-tc1");
    expect(typeof sub?.costUsd).toBe("number");
  });
});

describe("agentNodesOf: a parked session", () => {
  it("builds the map of the session id it is given, not the one on screen", () => {
    const state = stateWith([haiku], haiku.title);
    const nodes = agentNodesOf(
      "parked",
      state.session.history,
      state.session.loop,
      state.config.config.modelsByRole,
    );
    expect(nodes[0]?.id).toBe("main-parked");
    expect(nodes.find((n) => n.id === "sub-tc1")?.rootId).toBe("main-parked");
  });
});
