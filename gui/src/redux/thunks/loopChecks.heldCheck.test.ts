import { BuiltInToolNames } from "core/tools/builtIn";
import { createLoop, startItemRun } from "core/util/loopMode";
import { describe, expect, it, vi } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import { RootState } from "../store";
import { runLoopCheck } from "./loopChecks";

vi.mock("./evaluateToolPolicies", () => ({
  evaluateToolPolicy: async () => ({ policy: "allowedWithPermission" }),
}));

const NOW = new Date("2026-11-08T10:00:00Z");
const PLAN = {
  items: [{ id: "1", text: "Fix it", status: "pending" as const }],
  updatedAt: NOW.toISOString(),
};

describe("a loop check held for approval", () => {
  it("says it is the plan's check, not a call the item chose", async () => {
    const state = getEmptyRootState();
    const name = BuiltInToolNames.RunTerminalCommand;
    let current = {
      ...state,
      config: {
        ...state.config,
        config: {
          ...state.config.config,
          tools: [{ function: { name }, group: "Built-In" }],
        },
      },
      session: {
        ...state.session,
        history: [],
        loop: startItemRun(
          createLoop(PLAN, { now: NOW, sessionTokens: 0 }),
          "1",
          0,
          NOW,
        ),
      },
    } as unknown as RootState;
    const dispatch = vi.fn((action: any) => {
      if (action.type?.endsWith("setLoop")) {
        current = {
          ...current,
          session: { ...current.session, loop: action.payload },
        };
      }
      return action;
    }) as any;

    await runLoopCheck(
      dispatch,
      () => current,
      {} as never,
      { itemId: "1", command: "npm test" },
      NOW,
    );

    const [question] = current.session.loop!.questions;
    expect(question.approval?.check).toBe(true);
  });
});
