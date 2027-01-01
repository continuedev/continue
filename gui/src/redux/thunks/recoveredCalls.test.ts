import { AssistantChatMessage, PromptLog } from "core";
import { serializeTool } from "core/tools";
import { grepSearchTool } from "core/tools/definitions";
import { RECOVERED_ID_PREFIX } from "core/tools/callRecovery";
import { describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { RootState } from "../store";
import { streamNormalInput } from "./streamNormalInput";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const grepTool = serializeTool(grepSearchTool);
const grepName = grepTool.function.name;

/** One reply with one call, then a reply that only says it is done. */
async function run(id: string, argumentText: string, name = grepName) {
  const state = getEmptyRootState();
  state.config.config.selectedModelByRole.chat = {
    title: "Claude",
    model: "claude-3-5-sonnet-20241022",
    provider: "anthropic",
    underlyingProviderName: "anthropic",
    completionOptions: { promptCaching: false },
  };
  state.session.history = [
    {
      message: { id: "1", role: "user", content: "Search" },
      contextItems: [],
    },
  ];
  state.ui.toolSettings = { [grepName]: "allowedWithoutPermission" };
  state.session.id = "session-123";
  state.config.config.tools = [grepTool];
  const store = createMockStore(state);
  const messenger = store.mockIdeMessenger;
  const request = vi.spyOn(messenger, "request");
  messenger.responses["llm/compileChat"] = {
    compiledChatMessages: [{ role: "user", content: "Search" }],
    didPrune: false,
    contextPercentage: 0.1,
  };
  messenger.responses["tools/call"] = {
    contextItems: [],
    errorMessage: undefined,
  };
  let calls = 0;
  messenger.llmStreamChat = vi.fn().mockImplementation(() => {
    const first = ++calls === 1;
    return (async function* (): AsyncGenerator<
      AssistantChatMessage[],
      PromptLog
    > {
      yield [
        first
          ? {
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id,
                  type: "function",
                  function: { name, arguments: argumentText },
                },
              ],
            }
          : { role: "assistant", content: "Done." },
      ];
      return {
        prompt: "Search",
        completion: "",
        modelProvider: "anthropic",
        modelTitle: "Claude",
      };
    })();
  });

  await store.dispatch(streamNormalInput({}) as any);

  const session = (store.getState() as RootState).session;
  const sent = (channel: string) =>
    request.mock.calls.find((c) => c[0] === channel)?.[1] as any;
  const call = session.history.flatMap((i) => i.toolCallStates ?? [])[0];
  return { call, sent, store };
}

describe("a call that was repaired before it ran", () => {
  it("runs the arguments the permission check was given when the text was not valid JSON", async () => {
    const { call, sent } = await run("call-1", '{"query":"needle",}');

    const checked = sent("tools/evaluatePolicy");
    const ran = sent("tools/call").toolCall.function.arguments;
    expect(JSON.parse(ran)).toEqual({ query: "needle" });
    expect(checked.parsedArgs).toEqual({ query: "needle" });
    expect(call.sentArguments).toBe('{"query":"needle",}');
    expect(call.recoveries).toEqual([
      {
        kind: "json",
        before: '{"query":"needle",}',
        after: '{"query":"needle"}',
      },
    ]);
  });

  it("marks a call recovered from text and leaves a good call unmarked", async () => {
    const good = await run("call-1", '{"query":"needle"}');
    expect(good.call.recoveries).toBeUndefined();
    expect(good.call.sentArguments).toBeUndefined();

    const text = await run(`${RECOVERED_ID_PREFIX}0_abc`, '{"query":"needle"}');
    expect(text.call.recoveries?.map((r) => r.kind)).toEqual(["text-call"]);
  });

  it("records the name a call was asked for when it is run as another tool", async () => {
    const { call } = await run("call-1", '{"pattern":"needle"}', "Search");
    expect(call.recoveries).toEqual([
      { kind: "tool-name", before: "Search", after: grepName },
    ]);
  });

  it("repairs a raw line break inside a string without losing what follows", async () => {
    const { call, sent } = await run("call-1", '{"query":"a\nb","x":[1,2,],}');
    expect(JSON.parse(sent("tools/call").toolCall.function.arguments)).toEqual({
      query: "a\nb",
      x: [1, 2],
    });
    expect(call.recoveries?.map((r) => r.kind)).toEqual(["json"]);
  });

  // The lenient parser reads each of these as less than the model wrote
  it.each([
    '{"query":"needle","dry_run":True}',
    '{"query":"needle", "path": /tmp}',
    '{"query":"needle"}{"path":"src"}',
    '{"query":"needle","l":[1,False,3]}',
  ])("does not run %s, and tells the model to send JSON", async (text) => {
    const { call, sent } = await run("call-1", text);
    expect(sent("tools/call")).toBeUndefined();
    expect(sent("tools/evaluatePolicy")).toBeUndefined();
    expect(call.status).toBe("errored");
    expect(call.output?.[0].content).toContain("were not valid JSON");
    expect(call.output?.[0].content).toContain("true, false and null");
    expect(call.sentArguments).toBe(text);
    expect(call.recoveries).toBeUndefined();
  });

  it("does not repair or run text that stops part-way", async () => {
    const { call, sent } = await run("call-1", '{"query":"nee');
    expect(sent("tools/call")).toBeUndefined();
    expect(call.recoveries).toBeUndefined();
    expect(call.output?.[0].name).toBe("Cut off");
  });
});
