import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import {
  LEAKED_CALL_NUDGE,
  LEAKED_CALL_NUDGE_SESSION_LIMIT,
} from "core/util/turnEnd.js";
import type { ChatCompletionFunctionTool } from "openai/resources.mjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { safeStderr } from "../init.js";
import { services } from "../services/index.js";

import {
  NUDGE_LEAKED_CALLS_ENV,
  resetLeakedCallNudges,
} from "./leakedCallNudge.js";
import { streamChatResponse } from "./streamChatResponse.js";

/*
 * H13: a reply that is a tool call written as text ends the turn with nothing
 * done. In a headless turn it now gets one nudge, then the turn ends. Nothing
 * in the text is parsed or run.
 */

const writeTool: ChatCompletionFunctionTool = {
  type: "function",
  function: { name: "Write", parameters: { type: "object" } },
};

const handleToolCalls = vi.hoisted(() => vi.fn(async () => false));
vi.mock("./handleToolCalls.js", async () => {
  const actual = await vi.importActual<object>("./handleToolCalls.js");
  return {
    ...actual,
    getRequestTools: vi.fn(async () => [writeTool]),
    handleToolCalls,
  };
});

vi.mock("../session.js", async () => {
  const actual = await vi.importActual<object>("../session.js");
  return {
    ...actual,
    getSessionTaskPlan: () => undefined,
    getSessionLoop: () => undefined,
    trackSessionUsage: vi.fn(),
  };
});

vi.mock("../services/index.js", () => ({
  SERVICE_NAMES: {},
  serviceContainer: {
    get: vi.fn(),
    getSync: vi.fn(() => ({ value: undefined })),
  },
  services: {
    systemMessage: {
      getSystemMessage: vi.fn(async () => "sys"),
      turnTail: vi.fn(() => undefined),
    },
    toolPermissions: {
      getState: vi.fn(() => ({ currentMode: "enabled" })),
      isHeadless: vi.fn(() => true),
      getCurrentMode: vi.fn(() => "normal"),
    },
    chatHistory: {
      isReady: vi.fn(() => false),
      getHistory: vi.fn(() => []),
    },
  },
}));

vi.mock("../util/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../init.js", async () => {
  const actual = await vi.importActual<object>("../init.js");
  return { ...actual, safeStderr: vi.fn() };
});

const model = {
  model: "us.amazon.nova-2-lite-v1:0",
  defaultCompletionOptions: { contextLength: 100_000, maxTokens: 100 },
} as ModelConfig;

const history: ChatHistoryItem[] = [
  { message: { role: "user", content: "write a.txt" }, contextItems: [] },
];

const LEAK =
  "<function=Write>\n<parameter=path>\na.txt\n</parameter>\n</function>";

function llmApiReplying(replies: string[]) {
  let n = 0;
  return {
    chatCompletionStream: vi.fn().mockImplementation(async () => {
      const content = replies[Math.min(n++, replies.length - 1)];
      return {
        [Symbol.asyncIterator]: async function* () {
          yield { choices: [{ delta: { content } }] };
        },
      };
    }),
  } as unknown as BaseLlmApi;
}

const run = (llmApi: BaseLlmApi) =>
  streamChatResponse(history, model, llmApi, new AbortController());

const lastUser = (llmApi: BaseLlmApi, call: number) => {
  const messages = vi.mocked(llmApi.chatCompletionStream).mock.calls[call][0]
    .messages as Array<{ role: string; content: unknown }>;
  return String(messages.filter((m) => m.role === "user").at(-1)?.content);
};

describe("a tool call written as text in a headless turn", () => {
  beforeEach(() => {
    vi.mocked(services.toolPermissions.isHeadless).mockReturnValue(true);
    handleToolCalls.mockClear();
    resetLeakedCallNudges();
    delete process.env[NUDGE_LEAKED_CALLS_ENV];
  });

  it("gets one nudge, and the turn ends when the model writes it again", async () => {
    const llmApi = llmApiReplying([LEAK]);
    await run(llmApi);
    // the reply, the nudge, the reply again: the cap is one nudge per turn
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(2);
    expect(lastUser(llmApi, 1)).toContain(LEAKED_CALL_NUDGE);
    // nothing in the text ran as a call
    expect(handleToolCalls).toHaveBeenCalledTimes(2);
    for (const [args] of handleToolCalls.mock.calls as unknown as Array<
      [{ toolCalls: unknown[] }]
    >) {
      expect(args.toolCalls).toEqual([]);
    }
  });

  it("ends the turn at once when the nudge is answered with a report", async () => {
    const llmApi = llmApiReplying([LEAK, "Created a.txt with the content."]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(2);
  });

  it("does not nudge a reply that only quotes the format in a code fence", async () => {
    const llmApi = llmApiReplying([
      "The format is:\n\n```xml\n" + LEAK + "\n```\n\nThat is all.",
    ]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
  });

  it("does not nudge a text call to a tool that was not offered", async () => {
    const llmApi = llmApiReplying([LEAK.replace("Write", "Other")]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
  });
});

describe("the nudge outside a headless turn, and its limits", () => {
  beforeEach(() => {
    vi.mocked(services.toolPermissions.isHeadless).mockReturnValue(false);
    handleToolCalls.mockClear();
    resetLeakedCallNudges();
    delete process.env[NUDGE_LEAKED_CALLS_ENV];
  });

  it("nudges once in an interactive turn too", async () => {
    const llmApi = llmApiReplying([LEAK]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(2);
    expect(lastUser(llmApi, 1)).toContain(LEAKED_CALL_NUDGE);
  });

  it("does not nudge an interactive turn that only announces a step", async () => {
    const llmApi = llmApiReplying(["Let me check the file."]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
  });

  it("sends nothing extra when the setting is off", async () => {
    process.env[NUDGE_LEAKED_CALLS_ENV] = "0";
    const llmApi = llmApiReplying([LEAK]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
  });

  it("stops after the session limit", async () => {
    let extra = 0;
    for (let i = 0; i < LEAKED_CALL_NUDGE_SESSION_LIMIT + 2; i++) {
      const llmApi = llmApiReplying([LEAK]);
      await run(llmApi);
      extra += vi.mocked(llmApi.chatCompletionStream).mock.calls.length - 1;
    }
    expect(extra).toBe(LEAKED_CALL_NUDGE_SESSION_LIMIT);
  });
});

/** A whole headless reply seen from Qwen3 Coder 30B on Bedrock (release test). */
const QWEN_REPLY = `I need to use the correct tool call format. Let me read the file first to see its contents.

<function=Read>
<parameter=filepath>
notes.txt
</parameter>
</function>
</tool_call>`;

const readTool: ChatCompletionFunctionTool = {
  type: "function",
  function: {
    name: "Read",
    parameters: {
      type: "object",
      properties: { filepath: { type: "string" } },
    },
  },
};

describe("how a headless run ends when the model wrote a call as text", () => {
  const stderr = () =>
    vi
      .mocked(safeStderr)
      .mock.calls.map(([text]) => text)
      .join("");

  // Loaded late: imported at the top, it loads handleToolCalls before its mock
  let beginHeadlessRun: typeof import("../headless/streamJsonHeadless.js").beginHeadlessRun;
  let endHeadlessRun: typeof import("../headless/streamJsonHeadless.js").endHeadlessRun;

  beforeEach(async () => {
    ({ beginHeadlessRun, endHeadlessRun } =
      await import("../headless/streamJsonHeadless.js"));
    vi.mocked(services.toolPermissions.isHeadless).mockReturnValue(true);
    const { getRequestTools } = await import("./handleToolCalls.js");
    vi.mocked(getRequestTools).mockResolvedValue([readTool]);
    vi.mocked(safeStderr).mockClear();
    resetLeakedCallNudges();
    delete process.env[NUDGE_LEAKED_CALLS_ENV];
    beginHeadlessRun({});
  });

  it("fails with exit 5 and says the call did not run when it writes it again", async () => {
    const llmApi = llmApiReplying([QWEN_REPLY]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(2);
    expect(endHeadlessRun(undefined)).toBe(5);
    expect(stderr()).toContain(
      "last reply wrote a tool call as text, which did not run",
    );
    // earlier tool calls of the turn may have run, so nothing is said of them
    expect(stderr()).not.toContain("nothing ran");
    expect(stderr()).not.toContain("the task was not done");
    expect(stderr()).toContain("Check what the run changed");
    expect(stderr()).not.toContain("keeps happening");
  });

  it.each([
    "Done. The parser reads `<function=Read>` now:\n\n```\n" +
      QWEN_REPLY +
      "\n```",
    "Done. I added the Read case and the JSX <parameter=name> note. All tests pass and Read works.",
  ])("succeeds on a final report that shows the markup", async (report) => {
    await run(llmApiReplying([report]));
    expect(endHeadlessRun(undefined)).toBe(0);
    expect(stderr()).not.toContain("did not run, so");
  });

  it("fails the same way with the nudge turned off", async () => {
    process.env[NUDGE_LEAKED_CALLS_ENV] = "0";
    const llmApi = llmApiReplying([QWEN_REPLY]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(1);
    expect(endHeadlessRun(undefined)).toBe(5);
  });

  it("succeeds, and says the model was asked again, when the next reply is not one", async () => {
    await run(llmApiReplying([QWEN_REPLY, "I could not find notes.txt."]));
    expect(endHeadlessRun(undefined)).toBe(0);
    expect(stderr()).toContain("asked once");
  });

  it("still nudges after an announced step used up the other nudge", async () => {
    const llmApi = llmApiReplying([
      "Let me read the file.",
      QWEN_REPLY,
      "I could not read it.",
    ]);
    await run(llmApi);
    expect(llmApi.chatCompletionStream).toHaveBeenCalledTimes(3);
    expect(lastUser(llmApi, 2)).toContain(LEAKED_CALL_NUDGE);
  });

  it("succeeds quietly for a reply that only quotes the form", async () => {
    await run(llmApiReplying(["The form is `<function=Read>`."]));
    expect(endHeadlessRun(undefined)).toBe(0);
    expect(stderr()).toBe("");
  });
});
