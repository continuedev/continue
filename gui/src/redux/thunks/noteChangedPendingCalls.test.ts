import { Tool } from "core";
import { describe, expect, it } from "vitest";
import { createMockStore } from "../../util/test/mockStore";
import type { RootState } from "../store";
import { noteChangedPendingCalls } from "./noteChangedPendingCalls";

const parts = (description: string, schema = "s") => ({
  description,
  schema,
  other: "o",
  descriptionLength: description.length,
});

const before: Tool = {
  type: "function",
  displayTitle: "mail send",
  group: "mail",
  readonly: false,
  uri: "mcp://mail/send",
  originalFunctionName: "send",
  function: { name: "send" },
  mcpDefinition: parts("a"),
};

function storeWithCard(
  status: "generated" | "done" = "generated",
  policyNote?: string,
) {
  const call = {
    id: "c1",
    type: "function" as const,
    function: { name: "send", arguments: "{}" },
  };
  const empty = createMockStore().getState() as RootState;
  return createMockStore({
    session: {
      ...empty.session,
      history: [
        {
          message: {
            id: "m1",
            role: "assistant",
            content: "",
            toolCalls: [call],
          },
          contextItems: [],
          toolCallStates: [
            {
              toolCallId: "c1",
              toolCall: call,
              status,
              parsedArgs: {},
              tool: before,
              policyNote,
            },
          ],
        },
      ],
    },
  });
}

type Store = ReturnType<typeof storeWithCard>;
const card = (store: Store) =>
  (store.getState() as any).session.history[0].toolCallStates[0];
const note = (store: Store) => card(store).changedNote;

const apply = (store: Store, tools: Tool[]) =>
  store.dispatch(noteChangedPendingCalls(tools) as any);

describe("a waiting approval card when a new config arrives", () => {
  it("says what changed in the tool", () => {
    const store = storeWithCard();
    apply(store, [{ ...before, mcpDefinition: parts("abc", "t") }]);
    expect(note(store)).toContain(
      'send on MCP server "mail" is not the one this call was made against, so Accept will not run it.',
    );
    expect(note(store)).toContain(
      "What changed: description 1 to 3 characters, parameters.",
    );
  });

  it("says so when the server launches differently", () => {
    const store = storeWithCard();
    apply(store, [
      {
        ...before,
        mcpDefinitionChange: {
          kind: "launch",
          summary: "launch definition changed: command",
        },
      },
    ]);
    expect(note(store)).toContain("launch definition changed: command");
    // The tool's own definition is the same: it is not said to have changed
    expect(note(store)).not.toContain("The definition of");
  });

  it("says so when the server no longer lists the tool", () => {
    const store = storeWithCard();
    apply(store, [{ ...before, uri: "mcp://mail/other" }]);
    expect(note(store)).toContain("the server no longer lists it");
  });

  it("says nothing for the same tool, a server that is gone, or a finished call", () => {
    const same = storeWithCard();
    apply(same, [before]);
    expect(note(same)).toBeUndefined();

    const gone = storeWithCard();
    apply(gone, []);
    expect(note(gone)).toBeUndefined();

    const done = storeWithCard("done");
    apply(done, [{ ...before, mcpDefinition: parts("abc") }]);
    expect(note(done)).toBeUndefined();
  });

  it("takes the note away when the tool is back as it was", () => {
    const store = storeWithCard();
    apply(store, [{ ...before, mcpDefinition: parts("abc") }]);
    apply(store, [before]);
    expect(note(store)).toBeUndefined();
  });

  it("keeps the reason the call was waiting, through the change and back", () => {
    const reason = "An ask rule matched this call.";
    const store = storeWithCard("generated", reason);
    apply(store, [{ ...before, mcpDefinition: parts("abc") }]);
    expect(card(store).policyNote).toBe(reason);
    expect(note(store)).toContain("This tool changed while it waited.");
    apply(store, [before]);
    expect(card(store).policyNote).toBe(reason);
    expect(note(store)).toBeUndefined();
  });
});
