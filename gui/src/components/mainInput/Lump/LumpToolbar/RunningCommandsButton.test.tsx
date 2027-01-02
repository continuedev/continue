import { act, screen, within } from "@testing-library/react";
import type { CommandSummary } from "core/util/commandSummary";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MockIdeMessenger } from "../../../../context/MockIdeMessenger";
import { switchSession } from "../../../../redux/sessions/runtimesSlice";
import {
  newSession,
  setActive,
  setLoop,
  updateSubagentRun,
} from "../../../../redux/slices/sessionSlice";
import { setupStore } from "../../../../redux/store";
import {
  refreshCommands,
  setCommandsForTests,
} from "../../../../util/commandsStore";
import { registerLoopWorker } from "../../../../util/subagents/loopWorkers";
import { registerSubagentRun } from "../../../../util/subagents/registry";
import { renderWithProviders } from "../../../../util/test/render";
import { BlockSettingsTopToolbar } from "./BlockSettingsTopToolbar";

const row = (over: Partial<CommandSummary>): CommandSummary => ({
  id: "cmd-1",
  toolCallId: "call_1",
  command: "npm run dev",
  state: "running",
  startedAt: Date.now() - 65_000,
  lastLine: "listening on 3000",
  background: true,
  untold: false,
  ...over,
});

async function setup(rows: CommandSummary[], ownCalls = ["call_1", "call_2"]) {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.responseHandlers["commands/list"] = async () => rows as never;
  const stop = vi.fn(async () => ({ stopped: true }));
  ideMessenger.responseHandlers["commands/stop"] = stop as never;
  ideMessenger.responseHandlers["commands/output"] = async () =>
    ({ lines: ["a", "b"], moreLines: 5, path: "/tmp/x.log" }) as never;
  const store = setupStore({ ideMessenger });
  const view = await renderWithProviders(<BlockSettingsTopToolbar />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {
    store.dispatch(
      newSession({
        sessionId: "s1",
        title: "t",
        workspaceDirectory: "",
        history: [
          {
            message: {
              id: "a1",
              role: "assistant",
              content: "",
              toolCalls: ownCalls.map((id) => ({
                id,
                type: "function",
                function: { name: "run_terminal_command", arguments: "{}" },
              })),
            },
            contextItems: [],
          },
        ],
      } as never),
    );
    await refreshCommands(ideMessenger, "s1", ["s1"]);
  });
  return { ...view, stop, ideMessenger, store };
}

beforeEach(() => {
  setCommandsForTests([]);
});
afterEach(() => {
  vi.useRealTimers();
  setCommandsForTests([]);
});

const BUTTON = "block-settings-toolbar-running-commands";

describe("the background tasks control", () => {
  it("is not there when the session has no command, so the toolbar does not move", async () => {
    await setup([]);
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });

  it("shows how many run, with a label a screen reader can use", async () => {
    await setup([row({}), row({ id: "cmd-2", toolCallId: "call_2" })]);
    expect(screen.getByTestId(`${BUTTON}-count`).textContent).toBe("2");
    expect(screen.getByTestId(BUTTON).getAttribute("aria-label")).toBe(
      "2 background tasks. Show background tasks",
    );
  });

  it("lists a command core gave this session, including a subagent's", async () => {
    const { user } = await setup(
      [
        row({}),
        row({
          id: "cmd-9",
          toolCallId: "subagent_bg",
          command: "sleep 600",
        }),
      ],
      ["call_1"],
    );
    await user.click(screen.getByTestId(BUTTON));
    expect(await screen.findByTestId("command-row-cmd-1")).toBeTruthy();
    expect(screen.getByTestId("command-row-cmd-9")).toBeTruthy();
  });

  it("opens from the keyboard and shows state, running time and last line", async () => {
    const { user } = await setup([row({})]);
    screen.getByTestId(BUTTON).focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByTestId("command-row-cmd-1");
    expect(within(item).getByText("npm run dev")).toBeTruthy();
    expect(within(item).getByTestId("command-state-cmd-1").textContent).toBe(
      "Running",
    );
    expect(within(item).getByTestId("command-time").textContent).toMatch(
      /^1:0\d$/,
    );
    expect(within(item).getByTestId("command-last-cmd-1").textContent).toBe(
      "listening on 3000",
    );
    expect(within(item).getByLabelText("Stop npm run dev")).toBeTruthy();
    expect(within(item).queryByLabelText("Open t")).toBeNull();
  });

  it("stops a command through core", async () => {
    const { user, stop } = await setup([row({})]);
    await user.click(screen.getByTestId(BUTTON));
    await user.click(await screen.findByLabelText("Stop npm run dev"));
    expect(stop).toHaveBeenCalledWith({ sessionId: "s1", id: "cmd-1" });
  });

  it("shows the output of one command, and says how much is not shown", async () => {
    const { user } = await setup([row({})]);
    await user.click(screen.getByTestId(BUTTON));
    await user.click(
      await screen.findByLabelText("Show output of npm run dev"),
    );
    const out = await screen.findByTestId("command-output-cmd-1");
    expect(out.textContent).toContain("5 earlier lines not shown");
    expect(out.textContent).toContain("/tmp/x.log");
    expect(out.textContent).toContain("a\nb");
  });

  it("lists a finished command with how it ended, and no Stop", async () => {
    const { user } = await setup([
      row({ state: "exited", exitCode: 1, endedAt: Date.now() }),
    ]);
    expect(screen.queryByTestId(`${BUTTON}-count`)).toBeNull();
    expect(screen.getByTestId(BUTTON).getAttribute("aria-label")).toBe(
      "1 background task ended. Show background tasks",
    );
    await user.click(screen.getByTestId(BUTTON));
    expect((await screen.findByTestId("command-state-cmd-1")).textContent).toBe(
      "Failed (exit 1)",
    );
    expect(screen.queryByLabelText("Stop npm run dev")).toBeNull();
  });

  it("updates the running time every second without redrawing its sibling rows", async () => {
    const { user } = await setup([
      row({}),
      row({ id: "cmd-2", toolCallId: "call_2", command: "tsc --watch" }),
    ]);
    await user.click(screen.getByTestId(BUTTON));
    await screen.findByTestId("command-row-cmd-2");
    const sibling = () =>
      within(screen.getByTestId("command-row-cmd-1")).getByText("npm run dev");
    const time = () =>
      within(screen.getByTestId("command-row-cmd-2")).getByTestId(
        "command-time",
      ).textContent;
    const t0 = time();
    const nameNode = sibling();
    // Real time: the clock is one setInterval of 1 s
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2300));
    });
    expect(time()).not.toBe(t0);
    expect(sibling()).toBe(nameNode);
  });

  it("lists a running subagent of this chat, with Stop", async () => {
    const { user, store } = await setup([]);
    const controller = new AbortController();
    const unregister = registerSubagentRun("tc1", controller);
    try {
      await act(async () => {
        store.dispatch(
          newSession({
            sessionId: "s1",
            title: "t",
            workspaceDirectory: "",
            history: [
              {
                message: { id: "a1", role: "assistant", content: "" },
                contextItems: [],
                toolCallStates: [
                  {
                    toolCallId: "tc1",
                    toolCall: {
                      id: "tc1",
                      type: "function",
                      function: { name: "subagent", arguments: "{}" },
                    },
                    status: "calling",
                    parsedArgs: {},
                  },
                ],
              },
            ],
          } as never),
        );
        store.dispatch(
          updateSubagentRun({
            toolCallId: "tc1",
            run: {
              agent: "explore",
              prompt: "look",
              status: "running",
              toolCalls: [],
              text: "",
              startedAt: Date.now() - 5000,
            },
          }),
        );
      });
      expect(screen.getByTestId(BUTTON).getAttribute("aria-label")).toBe(
        "1 background task. Show background tasks",
      );
      await user.click(screen.getByTestId(BUTTON));
      const item = await screen.findByTestId("task-row-agent:s1:sub-tc1");
      expect(within(item).getByText("explore")).toBeTruthy();
      expect(within(item).getByText("Agent")).toBeTruthy();
      expect(within(item).getByLabelText("Open t")).toBeTruthy();
      await user.click(within(item).getByLabelText("Stop explore"));
      expect(controller.signal.aborted).toBe(true);
    } finally {
      unregister();
    }
  });

  it("lists a Loop worker of this chat, with Stop", async () => {
    const { user, store } = await setup([]);
    const controller = new AbortController();
    const unregister = registerLoopWorker("s1", "3", controller);
    try {
      await act(async () => {
        store.dispatch(
          setLoop({
            status: "running",
            parallel: [
              {
                itemId: "3",
                startedAt: new Date(Date.now() - 4000).toISOString(),
              },
            ],
            items: [{ id: "3" }],
          } as never),
        );
      });
      expect(screen.getByTestId(BUTTON).getAttribute("aria-label")).toBe(
        "1 background task. Show background tasks",
      );
      await user.click(screen.getByTestId(BUTTON));
      const item = await screen.findByTestId("task-row-agent:s1:worker-3");
      expect(within(item).getByText("item 3")).toBeTruthy();
      expect(within(item).getByText("Loop")).toBeTruthy();
      await user.click(within(item).getByLabelText("Stop item 3"));
      expect(controller.signal.aborted).toBe(true);
    } finally {
      unregister();
    }
  });

  it("lists a parked chat that is still working, and opens it", async () => {
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["commands/list"] = async () => [] as never;
    const store = setupStore({ ideMessenger });
    const { user } = await renderWithProviders(<BlockSettingsTopToolbar />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "alpha",
          title: "Alpha",
          workspaceDirectory: "",
          history: [
            {
              message: { id: "u", role: "user", content: "go" },
              contextItems: [],
            },
          ],
        } as never),
      );
      store.dispatch(setActive());
      store.dispatch(
        switchSession({
          load: {
            sessionId: "beta",
            title: "Beta",
            workspaceDirectory: "",
            history: [
              {
                message: { id: "u2", role: "user", content: "hi" },
                contextItems: [],
              },
            ],
          } as never,
        }),
      );
    });
    expect(store.getState().runtimes.parked["alpha"]).toBeDefined();
    expect(screen.getByTestId(BUTTON)).toBeTruthy();
    await user.click(screen.getByTestId(BUTTON));
    const item = await screen.findByTestId("task-row-chat:alpha");
    expect(within(item).getByTitle("Alpha")).toBeTruthy();
    expect(within(item).getByText("Working")).toBeTruthy();
    await user.click(within(item).getByLabelText("Open Alpha"));
    expect(store.getState().session.id).toBe("alpha");
  });

  it("stops a parked chat that is still working", async () => {
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["commands/list"] = async () => [] as never;
    const store = setupStore({ ideMessenger });
    const { user } = await renderWithProviders(<BlockSettingsTopToolbar />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "alpha",
          title: "Alpha",
          workspaceDirectory: "",
          history: [
            {
              message: { id: "u", role: "user", content: "go" },
              contextItems: [],
            },
          ],
        } as never),
      );
      store.dispatch(setActive());
      store.dispatch(
        switchSession({
          load: {
            sessionId: "beta",
            title: "Beta",
            workspaceDirectory: "",
            history: [
              {
                message: { id: "u2", role: "user", content: "hi" },
                contextItems: [],
              },
            ],
          } as never,
        }),
      );
    });
    await user.click(screen.getByTestId(BUTTON));
    const item = await screen.findByTestId("task-row-chat:alpha");
    await user.click(within(item).getByLabelText("Stop Alpha"));
    expect(store.getState().runtimes.parked["alpha"]?.isStreaming).toBe(false);
    expect(store.getState().session.id).toBe("beta");
  });

  it("lists a parked chat's command, and Stop and Show output use that chat", async () => {
    const ideMessenger = new MockIdeMessenger();
    const parked = row({ command: "npm run watch" });
    ideMessenger.responseHandlers["commands/list"] = async ({ sessionId }) =>
      (sessionId === "alpha" ? [parked] : []) as never;
    const stop = vi.fn(async () => ({ stopped: true }));
    ideMessenger.responseHandlers["commands/stop"] = stop as never;
    const output = vi.fn(async () => ({
      lines: ["ready"],
      moreLines: 0,
    }));
    ideMessenger.responseHandlers["commands/output"] = output as never;
    const store = setupStore({ ideMessenger });
    const { user } = await renderWithProviders(<BlockSettingsTopToolbar />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "alpha",
          title: "Alpha",
          workspaceDirectory: "",
          history: [
            {
              message: { id: "u", role: "user", content: "go" },
              contextItems: [],
            },
          ],
        } as never),
      );
      store.dispatch(
        switchSession({
          load: {
            sessionId: "beta",
            title: "Beta",
            workspaceDirectory: "",
            history: [
              {
                message: { id: "u2", role: "user", content: "hi" },
                contextItems: [],
              },
            ],
          } as never,
        }),
      );
      await refreshCommands(ideMessenger, "beta", ["beta", "alpha"]);
    });
    expect(screen.getByTestId(BUTTON)).toBeTruthy();
    await user.click(screen.getByTestId(BUTTON));
    const item = await screen.findByTestId("command-row-cmd-1");
    expect(within(item).getByTitle("Alpha")).toBeTruthy();
    await user.click(
      within(item).getByLabelText("Show output of npm run watch"),
    );
    expect(output).toHaveBeenCalledWith({ sessionId: "alpha", id: "cmd-1" });
    await user.click(within(item).getByLabelText("Open Alpha"));
    expect(store.getState().session.id).toBe("alpha");
  });

  it("stops a parked chat's command through core", async () => {
    const ideMessenger = new MockIdeMessenger();
    const parked = row({ command: "npm run watch" });
    ideMessenger.responseHandlers["commands/list"] = async ({ sessionId }) =>
      (sessionId === "alpha" ? [parked] : []) as never;
    const stop = vi.fn(async () => ({ stopped: true }));
    ideMessenger.responseHandlers["commands/stop"] = stop as never;
    const store = setupStore({ ideMessenger });
    const { user } = await renderWithProviders(<BlockSettingsTopToolbar />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "alpha",
          title: "Alpha",
          workspaceDirectory: "",
          history: [
            {
              message: { id: "u", role: "user", content: "go" },
              contextItems: [],
            },
          ],
        } as never),
      );
      store.dispatch(
        switchSession({
          load: {
            sessionId: "beta",
            title: "Beta",
            workspaceDirectory: "",
            history: [
              {
                message: { id: "u2", role: "user", content: "hi" },
                contextItems: [],
              },
            ],
          } as never,
        }),
      );
      await refreshCommands(ideMessenger, "beta", ["beta", "alpha"]);
    });
    await user.click(screen.getByTestId(BUTTON));
    await user.click(await screen.findByLabelText("Stop npm run watch"));
    expect(stop).toHaveBeenCalledWith({ sessionId: "alpha", id: "cmd-1" });
    expect(store.getState().session.id).toBe("beta");
  });
});
