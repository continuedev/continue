import { act, screen, waitFor } from "@testing-library/react";
import type { ChatHistoryItem } from "core";
import { describe, expect, it, vi } from "vitest";
import { setActive } from "../redux/slices/sessionSlice";
import type { RootState } from "../redux/store";
import { askToStopResponse } from "../redux/thunks/interruptConfirm";
import { createMockStore, getEmptyRootState } from "../util/test/mockStore";
import { renderWithProviders } from "../util/test/render";
import { InterruptConfirm, runningToolDetail } from "./InterruptConfirm";

const runningTool = (name: string, id = "t1"): ChatHistoryItem =>
  ({
    message: { id: `a-${id}`, role: "assistant", content: "" },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: id,
        status: "calling",
        parsedArgs: {},
        toolCall: {
          id,
          type: "function",
          function: { name, arguments: "{}" },
        },
      },
    ],
  }) as unknown as ChatHistoryItem;

async function renderWithRunningTool(name: string, streaming = true) {
  const base = getEmptyRootState();
  const store = createMockStore({
    session: {
      ...base.session,
      isStreaming: streaming,
      history: [
        {
          message: { id: "u1", role: "user", content: "go" },
          contextItems: [],
        },
        runningTool(name),
      ],
    } as typeof base.session,
  });
  const requests: Array<[string, unknown]> = [];
  store.mockIdeMessenger.responseHandlers["tools/cancel"] = async (
    data: unknown,
  ) => {
    requests.push(["tools/cancel", data]);
  };
  store.mockIdeMessenger.responseHandlers["process/killTerminalProcess"] =
    async (data: unknown) => {
      requests.push(["process/killTerminalProcess", data]);
    };
  const rendered = await renderWithProviders(<InterruptConfirm />, {
    store: store as never,
    mockIdeMessenger: store.mockIdeMessenger,
  });
  return {
    ...rendered,
    store: store as typeof store & { getState: () => RootState },
    requests,
  };
}

const rootState = (store: { getState: () => unknown }) =>
  store.getState() as RootState;

const callStatus = (store: { getState: () => unknown }) =>
  rootState(store).session.history.flatMap(
    (item) => item.toolCallStates ?? [],
  )[0].status;

describe("runningToolDetail", () => {
  it("names one tool or the number of tools, and the two ways to stop", () => {
    expect(runningToolDetail(1)).toMatch(/^An action is running\./);
    expect(runningToolDetail(undefined)).toMatch(/^An action is running\./);
    expect(runningToolDetail(3)).toMatch(/^3 actions are running\./);
    expect(runningToolDetail(1)).toContain("let it finish");
  });
});

describe("Stop while a tool runs", () => {
  it("asks with a third answer, to let the tool finish", async () => {
    const { store } = await renderWithRunningTool("grep_search");
    await act(async () => {
      store.dispatch(setActive());
      void store.dispatch(askToStopResponse() as never);
    });
    await waitFor(() =>
      expect(rootState(store).ui.interruptConfirm?.action).toBe("stopRunning"),
    );
    expect(
      screen.getByRole("button", { name: "Stop and end it" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Stop reply, let it finish" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep going" })).toBeTruthy();
  });

  it("does not offer it when only a reply streams", async () => {
    const base = getEmptyRootState();
    const store = createMockStore({
      session: { ...base.session, isStreaming: true } as typeof base.session,
    });
    await renderWithProviders(<InterruptConfirm />, {
      store: store as never,
      mockIdeMessenger: store.mockIdeMessenger,
    });
    await act(async () => {
      store.dispatch(setActive());
      void store.dispatch(askToStopResponse() as never);
    });
    await waitFor(() =>
      expect((store.getState() as RootState).ui.interruptConfirm?.action).toBe(
        "stop",
      ),
    );
    expect(screen.queryByRole("button", { name: /let it finish/ })).toBeNull();
  });

  it('"Stop and end it" cancels the tool and asks core to stop it', async () => {
    const { store, requests } = await renderWithRunningTool("grep_search");
    await act(async () => {
      store.dispatch(setActive());
      void store.dispatch(askToStopResponse() as never);
    });
    await act(async () => {
      screen.getByRole("button", { name: "Stop and end it" }).click();
    });
    await waitFor(() => expect(callStatus(store)).toBe("canceled"));
    expect(requests).toEqual([["tools/cancel", { toolCallId: "t1" }]]);
    expect(rootState(store).session.isStreaming).toBe(false);
  });

  it('"Stop and end it" kills a terminal command', async () => {
    const { store, requests } = await renderWithRunningTool(
      "run_terminal_command",
    );
    await act(async () => {
      store.dispatch(setActive());
      void store.dispatch(askToStopResponse() as never);
    });
    await act(async () => {
      screen.getByRole("button", { name: "Stop and end it" }).click();
    });
    await waitFor(() => expect(callStatus(store)).toBe("canceled"));
    expect(requests).toEqual([
      ["process/killTerminalProcess", { toolCallId: "t1" }],
    ]);
  });

  it('"Stop reply, let it finish" stops the reply and leaves the tool running', async () => {
    const { store, requests } = await renderWithRunningTool("grep_search");
    await act(async () => {
      store.dispatch(setActive());
      void store.dispatch(askToStopResponse() as never);
    });
    await act(async () => {
      screen.getByRole("button", { name: "Stop reply, let it finish" }).click();
    });
    await waitFor(() =>
      expect(rootState(store).session.isStreaming).toBe(false),
    );
    expect(callStatus(store)).toBe("calling");
    expect(requests).toEqual([]);
  });

  it("Keep going changes nothing", async () => {
    const { store, requests } = await renderWithRunningTool("grep_search");
    await act(async () => {
      store.dispatch(setActive());
      void store.dispatch(askToStopResponse() as never);
    });
    await act(async () => {
      screen.getByRole("button", { name: "Keep going" }).click();
    });
    expect(callStatus(store)).toBe("calling");
    expect(rootState(store).session.isStreaming).toBe(true);
    expect(requests).toEqual([]);
    expect(vi.isMockFunction(console.error)).toBe(false);
  });
});
