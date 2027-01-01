import { act, screen } from "@testing-library/react";
import { commandReports, reportMessage } from "core/util/boundaryReports";
import type { CommandSummary } from "core/util/commandSummary";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { setConfigResult, EMPTY_CONFIG } from "../../redux/slices/configSlice";
import {
  newSession,
  setInactive,
  setToolCallCalling,
} from "../../redux/slices/sessionSlice";
import { setupStore } from "../../redux/store";
import { refreshCommands, setCommandsForTests } from "../../util/commandsStore";
import { renderWithProviders } from "../../util/test/render";
import { BackgroundCommandsIdleNotice } from "./BackgroundCommandsIdleNotice";

// A thunk, as the real one is: the line runs it under the shown session
const tell = vi.hoisted(() => vi.fn(() => () => undefined));
vi.mock("../../redux/thunks/tellAgentOfCommands", () => ({
  tellAgentOfCommands: tell,
}));

const done: CommandSummary = {
  id: "cmd-1",
  toolCallId: "call_1",
  command: "npm test",
  state: "exited",
  exitCode: 1,
  startedAt: 1000,
  endedAt: Date.now(),
  lastLine: "1 failed",
  background: true,
  untold: true,
};

const assistant = (calls: string[]) => ({
  message: {
    id: "a1",
    role: "assistant",
    content: "started it",
    toolCalls: calls.map((id) => ({
      id,
      type: "function",
      function: { name: "run_terminal_command", arguments: "{}" },
    })),
  },
  contextItems: [],
});

async function setup(opts: { wake?: boolean; extraHistory?: unknown[] } = {}) {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.responseHandlers["commands/list"] = async () => [done] as never;
  const store = setupStore({ ideMessenger });
  const view = await renderWithProviders(<BackgroundCommandsIdleNotice />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {
    store.dispatch(
      setConfigResult({
        config: {
          ...EMPTY_CONFIG,
          ui: { wakeOnBackgroundCommandEnd: opts.wake ?? false },
        },
        errors: undefined,
        configLoadInterrupted: false,
      }),
    );
    store.dispatch(
      newSession({
        sessionId: "s1",
        title: "t",
        workspaceDirectory: "",
        history: [assistant(["call_1"]), ...(opts.extraHistory ?? [])],
      } as never),
    );
    store.dispatch(setInactive());
    await refreshCommands(ideMessenger, "s1");
  });
  return { ...view, store };
}

beforeEach(() => {
  setCommandsForTests([]);
  tell.mockClear();
});

describe("the line shown while the agent is idle", () => {
  it("says what ended and offers to tell the agent, without starting a turn", async () => {
    await setup();
    expect(
      screen.getByTestId("background-commands-idle").textContent,
    ).toContain("npm test finished (exit 1)");
    expect(tell).not.toHaveBeenCalled();
  });

  it("starts a turn only when the person asks", async () => {
    const { user } = await setup();
    await user.click(screen.getByText("Tell the agent"));
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it("is hidden by Dismiss", async () => {
    const { user } = await setup();
    await user.click(screen.getByText("Dismiss"));
    expect(screen.queryByTestId("background-commands-idle")).toBeNull();
    expect(tell).not.toHaveBeenCalled();
  });

  it("is not shown for an ending the history already told", async () => {
    const told = {
      message: {
        id: "r1",
        ...reportMessage(
          commandReports([
            {
              key: "call_1",
              id: "cmd-1",
              command: "npm test",
              kind: "exited",
              exitCode: 1,
              ranMs: 1,
              tail: [],
              moreLines: 0,
              readWith: "read_command_output",
            },
          ]),
        ),
      },
      contextItems: [],
    };
    await setup({ extraHistory: [told] });
    expect(screen.queryByTestId("background-commands-idle")).toBeNull();
  });

  it("with the setting on, wakes the agent once and shows no line", async () => {
    await setup({ wake: true });
    expect(tell).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("background-commands-idle")).toBeNull();
  });

  it("with the setting off (its default), never wakes the agent by itself", async () => {
    await setup({ wake: false });
    expect(tell).not.toHaveBeenCalled();
  });
});

describe("while a tool call of the reply is unanswered", () => {
  const waiting = (status: string) => ({
    message: { id: "a2", role: "assistant", content: "" },
    contextItems: [],
    toolCallStates: [{ toolCallId: "call_2", status, toolCall: {} }],
  });

  it("neither offers nor wakes while one waits for approval", async () => {
    await setup({ extraHistory: [waiting("generated")] });
    expect(screen.queryByTestId("background-commands-idle")).toBeNull();
    await setup({ wake: true, extraHistory: [waiting("generated")] });
    expect(tell).not.toHaveBeenCalled();
  });

  it("nor while one runs", async () => {
    const { store } = await setup({ extraHistory: [waiting("generated")] });
    act(() => {
      store.dispatch(setToolCallCalling({ toolCallId: "call_2" }));
    });
    expect(screen.queryByTestId("background-commands-idle")).toBeNull();
  });

  it("offers it again once every call is answered", async () => {
    await setup({ extraHistory: [waiting("done")] });
    expect(screen.getByText("Tell the agent")).toBeTruthy();
  });
});
