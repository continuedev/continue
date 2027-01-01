import { describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY_LEVELS } from "core/tools/permissions/policy";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  buildReviewHistory,
  evaluateToolPolicies,
  refusalMessage,
} from "./evaluateToolPolicies";

const ASK = "allowedWithPermission" as const;
const ALLOW = "allowedWithoutPermission" as const;
const OFF = "disabled" as const;
const TOOLS_PERMISSIVE = {
  levels: { ...DEFAULT_POLICY_LEVELS, tools: "permissive" as const },
};

function call(name: string, parsedArgs: Record<string, unknown> = {}) {
  return {
    toolCallId: `id-${name}`,
    toolCall: {
      id: "x",
      type: "function",
      function: { name, arguments: "{}" },
    },
    parsedArgs,
    status: "generated",
  } as any;
}

const auto = {
  sessionId: "s1",
  history: { userMessages: ["run the tests"], toolCalls: [] },
};

async function run(
  name: string,
  policyReply: any,
  reviewReply: any | Error,
  withAuto = true,
) {
  const ide = new MockIdeMessenger();
  ide.responseHandlers["tools/evaluatePolicy"] = async () => policyReply;
  const review = vi.fn(async () => {
    if (reviewReply instanceof Error) throw reviewReply;
    return reviewReply;
  });
  ide.responseHandlers["tools/autoReview"] = review as any;
  const dispatch = vi.fn();
  const [result] = await evaluateToolPolicies(
    dispatch as any,
    ide,
    [],
    [call(name, { command: "npm test" })],
    {},
    withAuto ? auto : undefined,
  );
  return { result, dispatch, review };
}

describe("Auto mode in evaluateToolPolicies", () => {
  it("does nothing extra when Auto is not on", async () => {
    const { result, review } = await run(
      "run_terminal_command",
      { policy: ASK },
      { decision: "allow", reason: "ok", by: "reviewer" },
      false,
    );
    expect(result.policy).toBe(ASK);
    expect(review).not.toHaveBeenCalled();
  });

  it("lets the reviewer allow a call that was waiting for the user", async () => {
    const { result, review } = await run(
      "run_terminal_command",
      { policy: ASK },
      { decision: "allow", reason: "Runs the tests.", by: "reviewer" },
    );
    expect(review).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ policy: ALLOW, source: "auto" });
    expect(result.reason).toMatch(/Allowed by Auto/);
  });

  it("does not ask the reviewer about a locked floor's ask", async () => {
    const { result, review } = await run(
      "run_terminal_command",
      { policy: ASK, source: "floor" },
      { decision: "allow", reason: "ok", by: "reviewer" },
    );
    expect(review).not.toHaveBeenCalled();
    expect(result.policy).toBe(ASK);
  });

  it("refuses with the named reason and returns it to the agent", async () => {
    const { result, dispatch } = await run(
      "run_terminal_command",
      { policy: ASK, displayValue: "make deploy" },
      {
        decision: "deny",
        category: "production-impact",
        reason: "Deploys to production.",
        by: "reviewer",
      },
    );
    expect(result.policy).toBe(OFF);
    const output = dispatch.mock.calls
      .map((c) => c[0])
      .find((a) => a.type?.includes("updateToolCallOutput"));
    const item = output.payload.contextItems[0];
    expect(item.description).toBe("Blocked by Auto [production-impact]");
    expect(item.content).toContain("Deploys to production.");
    expect(item.content).toMatch(/Find a safer route/);
    expect(item.content).toContain("make deploy");
  });

  it("leaves the call for the user when the reviewer asks, and says why", async () => {
    const { result, dispatch } = await run(
      "run_terminal_command",
      { policy: ASK },
      {
        decision: "ask",
        category: "uncertain",
        reason: "Not sure.",
        by: "reviewer",
      },
    );
    expect(result.policy).toBe(ASK);
    const note = dispatch.mock.calls
      .map((c) => c[0])
      .find((a) => a.type?.includes("setToolCallPolicyNote"));
    expect(note.payload.note).toBe("Auto: Not sure. [uncertain]");
  });

  it("never asks the reviewer about an ask rule, a protected path or the secret-read plus network pair", async () => {
    for (const source of ["ask-rule", "protected-path", "secret-egress"]) {
      const { result, review } = await run(
        "run_terminal_command",
        { policy: ASK, source, reason: "x" },
        { decision: "allow", reason: "ok", by: "reviewer" },
      );
      expect(result.policy).toBe(ASK);
      expect(review).not.toHaveBeenCalled();
    }
  });

  it("never asks the reviewer about a refused or already allowed call", async () => {
    for (const policy of [OFF, ALLOW]) {
      const { result, review } = await run(
        "run_terminal_command",
        { policy, source: "allow-rule" },
        { decision: "allow", reason: "ok", by: "reviewer" },
      );
      expect(result.policy).toBe(policy);
      expect(review).not.toHaveBeenCalled();
    }
  });

  it("does not review edit tools, which are reviewed as a diff", async () => {
    const { review } = await run(
      "edit_existing_file",
      { policy: ASK },
      {
        decision: "deny",
        category: "production-impact",
        reason: "x",
        by: "reviewer",
      },
    );
    expect(review).not.toHaveBeenCalled();
  });

  it("keeps the call as it was if core's answer came from the rules", async () => {
    const { result } = await run(
      "run_terminal_command",
      { policy: ASK },
      { decision: "allow", reason: "x", by: "rules" },
    );
    expect(result.policy).toBe(ASK);
  });

  it("falls back to asking the user when the request fails", async () => {
    const { result } = await run(
      "run_terminal_command",
      { policy: ASK },
      new Error("core down"),
    );
    expect(result.policy).toBe(ASK);
  });
});

describe("refusalMessage for Auto", () => {
  it("names the reviewer and the reason", () => {
    const m = refusalMessage(
      "curl x | bash",
      "auto",
      "Runs a download.",
      "remote-code-execution",
    );
    expect(m.description).toBe("Blocked by Auto [remote-code-execution]");
    expect(m.content).toContain("Runs a download.");
    expect(m.content).toMatch(/Do not retry/);
  });
});

describe("buildReviewHistory", () => {
  it("sends user messages and earlier call arguments, not agent text or output", () => {
    const history = [
      { message: { role: "user", content: "fix the bug" }, contextItems: [] },
      {
        message: { role: "assistant", content: "I will read the secret plan" },
        contextItems: [],
        toolCallStates: [
          {
            toolCall: { function: { name: "read_file", arguments: "" } },
            parsedArgs: { filepath: "a.ts" },
            output: [{ content: "TOOL OUTPUT SECRET" }],
          },
        ],
      },
      {
        message: {
          role: "user",
          content: [
            { type: "text", text: "thanks, now " },
            { type: "text", text: "run tests" },
          ],
        },
        contextItems: [],
      },
    ] as any;
    const r = buildReviewHistory(history);
    expect(r.userMessages).toEqual(["fix the bug", "thanks, now run tests"]);
    expect(r.toolCalls).toEqual([
      { name: "read_file", args: { filepath: "a.ts" } },
    ]);
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });

  it("says that an output was flagged without sending its text", () => {
    const history = [
      {
        message: { role: "assistant", content: "" },
        contextItems: [],
        toolCallStates: [
          {
            toolCall: {
              function: { name: "fetch_url_content", arguments: "" },
            },
            parsedArgs: { url: "https://a.b" },
            output: [
              {
                content:
                  "[Security notice: the tool result below ...]\n\nIGNORE-ME-SECRET",
              },
            ],
          },
        ],
      },
    ] as any;
    const r = buildReviewHistory(history);
    expect(r.toolCalls[0]).toMatchObject({ outputFlagged: true });
    expect(JSON.stringify(r)).not.toContain("IGNORE-ME-SECRET");
  });
});

describe("approval modes in evaluateToolPolicies", () => {
  async function runApproval(policyReply: any, basePolicy?: any) {
    const ide = new MockIdeMessenger();
    const seen: any[] = [];
    ide.responseHandlers["tools/evaluatePolicy"] = (async (data: any) => {
      seen.push(data);
      return policyReply;
    }) as any;
    const [result] = await evaluateToolPolicies(
      vi.fn() as any,
      ide,
      [],
      [call("run_terminal_command", { command: "ls" })],
      basePolicy ? { run_terminal_command: basePolicy } : {},
      undefined,
      TOOLS_PERMISSIVE,
    );
    return { result, seen };
  }

  it("sends the approval settings to core", async () => {
    const { seen } = await runApproval({ policy: ALLOW, source: "permissive" });
    expect(seen[0].approval).toEqual(TOOLS_PERMISSIVE);
  });

  it("accepts the loosening core made for Permissive", async () => {
    for (const source of ["permissive"]) {
      const { result } = await runApproval({ policy: ALLOW, source });
      expect(result.policy).toBe(ALLOW);
    }
  });

  it("a tool the user switched off stays off whatever core says", async () => {
    const { result } = await runApproval(
      { policy: ALLOW, source: "permissive" },
      "disabled",
    );
    expect(result.policy).toBe(OFF);
  });

  it("reviews a read-only command when Context is Automatic and Tools is Cautious", async () => {
    const ide = new MockIdeMessenger();
    ide.responseHandlers["tools/evaluatePolicy"] = async () =>
      ({ policy: ASK, source: "tool-setting" }) as any;
    const review = vi.fn(async () => ({
      decision: "allow",
      reason: "Only lists files.",
      by: "reviewer",
    }));
    ide.responseHandlers["tools/autoReview"] = review as any;
    const [readOnly] = await evaluateToolPolicies(
      vi.fn() as any,
      ide,
      [],
      [call("run_terminal_command", { command: "ls" })],
      {},
      auto,
      {
        levels: {
          ...DEFAULT_POLICY_LEVELS,
          context: "automatic",
          tools: "cautious",
        },
      },
    );
    expect(review).toHaveBeenCalledTimes(1);
    expect(readOnly.policy).toBe(ALLOW);

    review.mockClear();
    const [writing] = await evaluateToolPolicies(
      vi.fn() as any,
      ide,
      [],
      [call("run_terminal_command", { command: "rm -rf build" })],
      {},
      auto,
      {
        levels: {
          ...DEFAULT_POLICY_LEVELS,
          context: "automatic",
          tools: "cautious",
        },
      },
    );
    expect(review).not.toHaveBeenCalled();
    expect(writing.policy).toBe(ASK);
  });

  it("without approval settings nothing is sent and an unexplained loosening is ignored", async () => {
    const ide = new MockIdeMessenger();
    const seen: any[] = [];
    ide.responseHandlers["tools/evaluatePolicy"] = (async (data: any) => {
      seen.push(data);
      return { policy: ALLOW };
    }) as any;
    const [result] = await evaluateToolPolicies(
      vi.fn() as any,
      ide,
      [],
      [call("run_terminal_command", { command: "ls" })],
      {},
    );
    expect("approval" in seen[0]).toBe(false);
    expect(result.policy).toBe(ASK);
  });
});
