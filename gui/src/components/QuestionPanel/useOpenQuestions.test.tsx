import { act, renderHook, waitFor } from "@testing-library/react";
import type { Session } from "core";
import type { PropsWithChildren } from "react";
import { Provider } from "react-redux";
import { expect, it } from "vitest";
import { IdeMessengerProvider } from "../../context/IdeMessenger";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { switchSession } from "../../redux/sessions/runtimesSlice";
import { newSession } from "../../redux/slices/sessionSlice";
import { setupStore } from "../../redux/store";
import { useOpenQuestions } from "./useOpenQuestions";

const DECISION = { question: "Which database?", options: ["SQLite", "MySQL"] };

/** A chat whose plan asks one question, with a file of its own */
const chat = (id: string): Session =>
  ({
    sessionId: id,
    title: id,
    workspaceDirectory: "",
    history: [
      { message: { id: "u", role: "user", content: "go" }, contextItems: [] },
      {
        message: { id: "a", role: "assistant", content: "" },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: `plan-${id}`,
            toolCall: {
              id: `plan-${id}`,
              type: "function",
              function: { name: "present_plan", arguments: "{}" },
            },
            parsedArgs: {
              title: "Plan",
              plan: "",
              todos: ["One"],
              decisions: [DECISION],
            },
            status: "done",
            output: [
              {
                name: "Plan",
                description: "",
                content: "",
                uri: { type: "file", value: `file:///ws/${id}.md` },
              },
            ],
          },
        ],
      },
    ],
  }) as unknown as Session;

it("an answer written after another chat was opened is not recorded in that chat's plan", async () => {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.ide.readFile = async () => "# Plan\n";
  const store = setupStore({ ideMessenger });
  store.dispatch(newSession(chat("A")));
  const wrapper = ({ children }: PropsWithChildren) => (
    <IdeMessengerProvider messenger={ideMessenger}>
      <Provider store={store}>{children}</Provider>
    </IdeMessengerProvider>
  );
  const { result } = renderHook(() => useOpenQuestions(), { wrapper });
  await waitFor(() => expect(result.current.fileDecisions).toBeDefined());
  expect(result.current.decisions).toHaveLength(1);

  // The answer to A's question is being written to A's file meanwhile
  const recordInA = result.current.setFileDecisions;
  await act(async () => {
    store.dispatch(switchSession({ load: chat("B") }));
  });
  await waitFor(() => expect(result.current.fileUri).toBe("file:///ws/B.md"));
  await waitFor(() => expect(result.current.fileDecisions).toBeDefined());
  act(() => recordInA([{ ...DECISION, answer: "SQLite" }]));
  expect(result.current.decisions).toHaveLength(1);

  // B's own answer is recorded
  act(() =>
    result.current.setFileDecisions([{ ...DECISION, answer: "MySQL" }]),
  );
  expect(result.current.decisions).toHaveLength(0);
});
