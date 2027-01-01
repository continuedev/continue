import { JSONContent } from "@tiptap/core";
import {
  AssistantChatMessage,
  ModelDescription,
  PromptLog,
  ToolCallDelta,
} from "core";
import { serializeTool } from "core/tools";
import { grepSearchTool } from "core/tools/definitions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { RootState } from "../store";
import { streamResponseThunk } from "./streamResponse";
import {
  clearLatestToolCallEvidence,
  latestToolCallEvidence,
  recordToolCallEvidence,
} from "./toolCallEvidence";
import { ToolCallDeltaRecorder } from "core/tools/toolCallEvidence";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));
vi.mock("uuid", () => ({ v4: vi.fn(() => "mock-uuid-123") }));
vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({ resolveEditorContent: vi.fn() }),
);
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";

/*
 * The evidence record of a malformed reply: made where the reply's calls are
 * resolved, kept on the surviving calls, shapes only.
 */

const grepTool = serializeTool(grepSearchTool);
const grepName = grepTool.function.name;
const CLAUDE: ModelDescription = {
  title: "Claude 3.5 Sonnet",
  model: "claude-3-5-sonnet-20241022",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
  completionOptions: { reasoningBudgetTokens: 2048, promptCaching: false },
};
const SECRET_ARG = "SENTINEL-ARGUMENT-VALUE";
const SECRET_ID = "SENTINEL-CALL-ID-1234";

const editorState: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "go" }] }],
};

beforeEach(() => {
  vi.mocked(resolveEditorContent).mockResolvedValue({
    selectedContextItems: [],
    selectedCode: [],
    content: "go",
    legacyCommandWithInput: undefined,
  });
  clearLatestToolCallEvidence();
});
// Spies only: restoreAllMocks would also reset the mocked editor content
afterEach(() => vi.mocked(console.warn).mockRestore?.());

/*
 * Redux Toolkit's development checks warn on the same console when one of
 * them takes longer than 32 ms, which a busy machine makes happen at any
 * dispatch. Every reply below gets one such warning on purpose, so the tests
 * count the record's own warning and nothing else.
 */
const SLOW_MACHINE_WARNING =
  "ImmutableStateInvariantMiddleware took 34ms, which is more than the warning threshold of 32ms.";
const evidenceWarnings = (warn: { mock: { calls: unknown[][] } }) =>
  warn.mock.calls
    .map((call) => String(call[0]))
    .filter((text) => text.startsWith("Malformed tool call"));

async function runReply(deltas: ToolCallDelta[], thinkingAfter: number[] = []) {
  const base = getEmptyRootState();
  const initial: RootState = {
    ...base,
    config: {
      ...base.config,
      config: {
        ...base.config.config,
        selectedModelByRole: {
          ...base.config.config.selectedModelByRole,
          chat: CLAUDE,
        },
      },
    },
  };
  initial.session.history = [
    { message: { id: "1", role: "user", content: "go" }, contextItems: [] },
  ];
  initial.session.id = "session-1";
  initial.config.config.tools = [grepTool];
  initial.ui.toolSettings = { [grepName]: "allowedWithoutPermission" };
  const store = createMockStore(initial);
  store.mockIdeMessenger.responses["llm/compileChat"] = {
    compiledChatMessages: [{ role: "user", content: "go" }],
    didPrune: false,
    contextPercentage: 0.9,
  };
  store.mockIdeMessenger.responses["tools/call"] = {
    contextItems: [],
    errorMessage: undefined,
  };
  let requests = 0;
  store.mockIdeMessenger.llmStreamChat = vi.fn().mockImplementation(() => {
    requests++;
    console.warn(SLOW_MACHINE_WARNING);
    async function* gen(): AsyncGenerator<AssistantChatMessage[], PromptLog> {
      if (requests === 1) {
        for (const [i, delta] of deltas.entries()) {
          if (thinkingAfter.includes(i)) {
            yield [{ role: "thinking", content: "hm" } as any];
          }
          yield [{ role: "assistant", content: "", toolCalls: [delta] }];
        }
      } else {
        yield [{ role: "assistant", content: "done" }];
      }
      return {
        prompt: "p",
        completion: "c",
        modelProvider: "anthropic",
        modelTitle: "Claude 3.5 Sonnet",
      };
    }
    return gen();
  });
  await store.dispatch(
    streamResponseThunk({
      editorState,
      modifiers: { useCodebase: false, noContext: false },
    }) as any,
  );
  const state = store.getState() as RootState;
  return state.session.history.flatMap((i) => i.toolCallStates ?? []);
}

describe("tool call evidence", () => {
  it("shows a nameless call's first delta without an index and a later one with it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = await runReply(
      [
        {
          id: SECRET_ID,
          type: "function",
          function: { arguments: `{"query":` },
        },
        {
          index: 0,
          function: { arguments: `"${SECRET_ARG}"}` },
        },
      ],
      [1],
    );
    expect(calls).toHaveLength(1);
    const evidence = calls[0].evidence ?? "";
    expect(evidence).toContain("Conditions: nameless-with-arguments");
    const deltaLines = evidence
      .split("\n")
      .filter((l) => l.trim().startsWith("#"))
      .map((l) => l.trim());
    expect(deltaLines).toEqual([
      "#0 id=first name=0 index=none args=9",
      `#1 id=none name=0 index=0 args=${SECRET_ARG.length + 3} thinking-before`,
    ]);
    expect(evidence).toContain("name missing");
    expect(evidence).toContain("result given to the model: This tool call");
    expect(latestToolCallEvidence()).toBe(evidence);
    expect(evidenceWarnings(warn)).toHaveLength(1);
    expect(evidenceWarnings(warn)[0]).toContain(
      "Malformed tool call (nameless-with-arguments)",
    );
  });

  it("keeps no argument value and no id anywhere in the record", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = await runReply([
      {
        id: SECRET_ID,
        type: "function",
        function: { arguments: `{"query":"${SECRET_ARG}"}` },
      },
    ]);
    const everything = [
      calls[0].evidence,
      latestToolCallEvidence(),
      ...warn.mock.calls.flat().map(String),
    ].join("\n");
    expect(everything).toContain("nameless-with-arguments");
    expect(everything).not.toContain(SECRET_ARG);
    expect(everything).not.toContain(SECRET_ID);
  });

  it("records nothing for a clean reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = await runReply([
      {
        id: SECRET_ID,
        type: "function",
        index: 0,
        function: { name: grepName, arguments: `{"query":"${SECRET_ARG}"}` },
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].evidence).toBeUndefined();
    expect(latestToolCallEvidence()).toBeUndefined();
    expect(evidenceWarnings(warn)).toEqual([]);
  });

  it("lists at most the first 40 and the last 10 deltas of a 500-delta reply", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const deltas: ToolCallDelta[] = [
      { id: SECRET_ID, type: "function", function: { arguments: "{" } },
    ];
    for (let i = 1; i < 500; i++) {
      deltas.push({ function: { arguments: i === 499 ? "}" : " " } });
    }
    const calls = await runReply(deltas);
    const evidence = calls[0].evidence ?? "";
    const lines = evidence.split("\n").filter((l) => l.trim().startsWith("#"));
    expect(lines).toHaveLength(50);
    expect(evidence).toContain("Deltas: 500 in arrival order (450 omitted");
    expect(lines[0].trim().startsWith("#0 ")).toBe(true);
    expect(lines[39].trim().startsWith("#39 ")).toBe(true);
    expect(lines[40].trim().startsWith("#490 ")).toBe(true);
    expect(lines[49].trim().startsWith("#499 ")).toBe(true);
  });
});

describe("text-format parse failure", () => {
  it("is recorded with the parser's message and the deltas that came before it", () => {
    const recorder = new ToolCallDeltaRecorder();
    recorder.noteDelta({ function: { name: "read_file" } });
    const dispatch = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const text = recordToolCallEvidence(dispatch, {
      before: [],
      after: [],
      recorder,
      meta: {
        provider: "ollama",
        model: "m",
        format: "text",
        dialect: "codeblocks",
        offered: [grepTool],
      },
      parseError: new Error("Invalid begin arg line"),
    });
    expect(text).toContain("Conditions: text-format-parse-failed");
    expect(text).toContain("Parser: Invalid begin arg line");
    expect(text).toContain("Tools: text, dialect codeblocks, 1 offered");
    expect(text).toContain("#0 id=none name=9 index=none args=0");
    // No call survived to carry it: it is held for the error's "Copy details"
    expect(dispatch).not.toHaveBeenCalled();
    expect(latestToolCallEvidence()).toBe(text);
    warn.mockRestore();
  });
});
