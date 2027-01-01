import { JSONContent } from "@tiptap/core";
import { AssistantChatMessage, InputModifiers, PromptLog } from "core";
import { serializeTool } from "core/tools";
import { grepSearchTool, runTerminalCommandTool } from "core/tools/definitions";
import { evaluateToolPolicyWithRules } from "core/tools/permissions/evaluate";
import type { PolicyLevels } from "core/tools/permissions/policy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { builtinForPreset } from "core/tools/permissions/safetyDegrees";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import {
  describeActivity,
  selectActivityInput,
} from "../../util/streamActivity";
import { RootState } from "../store";
import { streamResponseThunk } from "./streamResponse";
import { TOOL_CHECK_BOUND_MS } from "./toolCheck";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));
vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({
    resolveEditorContent: vi.fn(async () => ({
      selectedContextItems: [],
      selectedCode: [],
      content: "Search the code",
      legacyCommandWithInput: undefined,
    })),
  }),
);

const grepTool = serializeTool(grepSearchTool);
const terminalTool = serializeTool(runTerminalCommandTool);

const editorState: JSONContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Search the code" }] },
  ],
};
const modifiers: InputModifiers = { useCodebase: false, noContext: true };

const IDGAF: PolicyLevels = {
  context: "idgaf",
  tools: "idgaf",
  edits: "idgaf",
  plan: "idgaf",
  questions: "idgaf",
};

/** A chat model, as streamResponse.test.ts sets it up (not imported: importing a test file runs its tests) */
function rootState(): RootState {
  const state = getEmptyRootState();
  return {
    ...state,
    config: {
      ...state.config,
      config: {
        ...state.config.config,
        selectedModelByRole: {
          ...state.config.config.selectedModelByRole,
          chat: {
            title: "Claude",
            model: "claude-x",
            provider: "anthropic",
            underlyingProviderName: "anthropic",
            completionOptions: { promptCaching: false },
          } as never,
        },
      },
    },
  };
}

/** A turn whose reply calls one tool, then answers in text after its result */
function turn(
  toolName: string,
  args: Record<string, unknown>,
  setup: (state: RootState) => void = () => {},
) {
  const state = rootState();
  state.session.history = [
    {
      message: { id: "1", role: "user", content: "Search the code" },
      contextItems: [],
    },
  ];
  state.session.id = "session-1";
  state.config.config.tools = [grepTool, terminalTool];
  state.ui.toolSettings = {};
  // The IDGAF preset: every area at IDGAF, its safety checks off
  state.ui.policyLevels = { ...IDGAF };
  state.ui.policyExtras = {
    ...state.ui.policyExtras,
    builtin: builtinForPreset("idgaf"),
  };
  setup(state);
  const store = createMockStore(state);
  const ide = store.mockIdeMessenger;
  ide.responses["llm/compileChat"] = {
    compiledChatMessages: [{ role: "user", content: "Search the code" }],
    didPrune: false,
    contextPercentage: 0.1,
  };
  ide.responses["tools/call"] = {
    contextItems: [{ name: "Result", description: "", content: "found it" }],
    errorMessage: undefined,
  };
  let streams = 0;
  ide.llmStreamChat = vi
    .fn()
    .mockImplementation(async function* (): AsyncGenerator<
      AssistantChatMessage[],
      PromptLog
    > {
      streams++;
      if (streams === 1) {
        yield [
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "call-1",
                type: "function",
                function: { name: toolName, arguments: JSON.stringify(args) },
              },
            ],
          },
        ];
      } else {
        yield [{ role: "assistant", content: "Done." }];
      }
      return {
        prompt: "",
        completion: "",
        modelProvider: "anthropic",
        modelTitle: "Claude",
      };
    }) as never;
  const run = store.dispatch(
    streamResponseThunk({ editorState, modifiers }) as never,
  ) as unknown as Promise<unknown>;
  const read = () => store.getState() as RootState;
  const call = () =>
    read()
      .session.history.flatMap((i) => i.toolCallStates ?? [])
      .find((c) => c.toolCallId === "call-1");
  const line = () =>
    describeActivity(selectActivityInput(read()), Date.now()).text;
  return { store, ide, run, read, call, line };
}

/** The core verdict for this request, computed by core's own evaluator */
function coreVerdict(data: any) {
  const tool =
    data.toolName === terminalTool.function.name
      ? runTerminalCommandTool
      : grepSearchTool;
  return evaluateToolPolicyWithRules({
    tool: tool as never,
    toolName: data.toolName,
    basePolicy: data.basePolicy,
    parsedArgs: data.parsedArgs ?? {},
    permissions: undefined,
    approval: data.approval,
    shell: "bash",
  });
}

const never = () => new Promise<never>(() => {});
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

let saved: typeof TOOL_CHECK_BOUND_MS;
beforeEach(() => {
  saved = { ...TOOL_CHECK_BOUND_MS };
  // Short bounds, so the test waits for them on the real clock
  TOOL_CHECK_BOUND_MS.arguments = 1_000;
  TOOL_CHECK_BOUND_MS["edit-file"] = 1_000;
  TOOL_CHECK_BOUND_MS.rules = 1_000;
  TOOL_CHECK_BOUND_MS.reviewer = 1_000;
  TOOL_CHECK_BOUND_MS.audit = 1_000;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  Object.assign(TOOL_CHECK_BOUND_MS, saved);
  vi.restoreAllMocks();
});

describe("the step from the end of the reply to the tool starting", () => {
  it("an arguments check that never answers holds the turn until its bound, then the call is not run and the turn goes on", async () => {
    const t = turn(grepTool.function.name, { query: "x" });
    t.ide.responseHandlers["tools/preprocessArgs"] = never as never;
    t.ide.responseHandlers["tools/evaluatePolicy"] = (async (d: any) =>
      coreVerdict(d)) as never;

    await tick(150);
    // Held: still streaming, the call written and not run, the line says why
    expect(t.read().session.isStreaming).toBe(true);
    expect(t.call()?.status).toBe("generated");
    expect.soft(t.line()).toBe("Checking the action's arguments");

    await Promise.race([t.run, tick(5_000)]);
    expect(t.call()?.status).toBe("errored");
    const out = t.call()?.output?.[0]?.content ?? "";
    expect(out).toContain(
      "did not finish checking its arguments within 1 s, so nothing was read, written or run",
    );
    expect(out).not.toMatch(/try again|same call/i);
    expect(t.ide.llmStreamChat).toHaveBeenCalledTimes(2);
    expect(t.read().session.isStreaming).toBe(false);
  });

  it("a rules check that never answers holds the turn until its bound, then refuses the call and says the rules were not checked", async () => {
    const t = turn(grepTool.function.name, { query: "x" });
    t.ide.responseHandlers["tools/preprocessArgs"] = (async () => ({
      preprocessedArgs: undefined,
    })) as never;
    t.ide.responseHandlers["tools/evaluatePolicy"] = never as never;

    await tick(150);
    expect(t.read().session.isStreaming).toBe(true);
    expect(t.call()?.status).toBe("generated");
    expect.soft(t.line()).toBe("Checking your rules for the action");

    await Promise.race([t.run, tick(5_000)]);
    expect(t.call()?.status).toBe("errored");
    const out = t.call()?.output?.[0]?.content ?? "";
    expect(out).toContain(
      "was not run: the editor did not answer the rules check",
    );
    expect(out).toContain("a call is never run unchecked");
    expect(t.read().session.isStreaming).toBe(false);
  });

  it("a slow check is recorded, step by step, without argument values", async () => {
    // The record threshold is real (5 s); hold the arguments check past it
    TOOL_CHECK_BOUND_MS.arguments = 5_200;
    const t = turn(grepTool.function.name, { query: "secret-value" });
    t.ide.responseHandlers["tools/preprocessArgs"] = never as never;
    t.ide.responseHandlers["tools/evaluatePolicy"] = (async (d: any) =>
      coreVerdict(d)) as never;
    const { TOOL_CHECK_RECORD_AFTER_MS } =
      await import("core/tools/checkTiming");
    expect(TOOL_CHECK_RECORD_AFTER_MS).toBe(5_000);
    const post = vi.spyOn(t.ide, "post");
    await Promise.race([t.run, tick(9_000)]);
    const record = post.mock.calls.find(
      ([type]) => type === "tools/checkTiming",
    );
    expect(record).toBeDefined();
    const data = record![1] as any;
    expect(data.tools).toEqual([grepTool.function.name]);
    expect(data.steps.map((s: any) => s.step)).toEqual(["arguments"]);
    expect(data.steps[0].ms).toBeGreaterThanOrEqual(5_000);
    expect(JSON.stringify(data)).not.toContain("secret-value");
  }, 15_000);
});

describe("the reviewer model at IDGAF", () => {
  const autoOn = (state: RootState, levels: Partial<PolicyLevels>) => {
    state.config.config.experimental = {
      ...state.config.config.experimental,
      enableAutoApproval: true,
    };
    state.config.config.selectedModelByRole = {
      ...state.config.config.selectedModelByRole,
      reviewer: { title: "Reviewer", model: "r", provider: "openai" } as never,
    };
    state.ui.policyLevels = { ...IDGAF, ...levels };
  };

  async function reviews(levels: Partial<PolicyLevels>, command: string) {
    const t = turn(terminalTool.function.name, { command }, (s) =>
      autoOn(s, levels),
    );
    const review = vi.fn(async () => ({
      decision: "allow",
      reason: "ok",
      by: "reviewer",
    }));
    t.ide.responseHandlers["tools/preprocessArgs"] = (async () => ({
      preprocessedArgs: undefined,
    })) as never;
    t.ide.responseHandlers["tools/evaluatePolicy"] = (async (d: any) =>
      coreVerdict(d)) as never;
    t.ide.responseHandlers["tools/autoReview"] = review as never;
    await Promise.race([t.run, tick(5_000)]);
    return { review, t };
  }

  it("is never asked when every area is at IDGAF", async () => {
    const { review, t } = await reviews({}, "npm install left-pad");
    expect(review).not.toHaveBeenCalled();
    expect(t.call()?.status).toBe("done");
  });

  it("is not asked when another area is Automatic and the call's own area is IDGAF", async () => {
    const { review, t } = await reviews(
      { context: "automatic" },
      "npm install left-pad",
    );
    expect(review).not.toHaveBeenCalled();
    expect(t.call()?.status).toBe("done");
  });

  it("is asked when the call's own area is Automatic and the call would ask (the harness sees a review)", async () => {
    const { review } = await reviews(
      { tools: "automatic" },
      "npm install left-pad",
    );
    expect(review).toHaveBeenCalledTimes(1);
  });
});
