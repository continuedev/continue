import { act, screen, within } from "@testing-library/react";
import type { CommandSummary } from "core/util/commandSummary";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MockIdeMessenger } from "../../../../context/MockIdeMessenger";
import { newSession } from "../../../../redux/slices/sessionSlice";
import { setupStore } from "../../../../redux/store";
import {
  refreshCommands,
  setCommandsForTests,
} from "../../../../util/commandsStore";
import { renderWithProviders } from "../../../../util/test/render";
import { BlockSettingsTopToolbar } from "./BlockSettingsTopToolbar";

const stateLabelSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../../util/commandRows", async (orig) => {
  const real = await orig<typeof import("../../../../util/commandRows")>();
  return {
    ...real,
    stateLabel: (c: CommandSummary) => {
      stateLabelSpy();
      return real.stateLabel(c);
    },
  };
});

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
    await refreshCommands(ideMessenger, "s1");
  });
  return { ...view, stop, ideMessenger };
}

beforeEach(() => {
  setCommandsForTests([]);
  stateLabelSpy.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  setCommandsForTests([]);
});

const BUTTON = "block-settings-toolbar-running-commands";

describe("the running commands control", () => {
  it("is not there when the session has no command, so the toolbar does not move", async () => {
    await setup([]);
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });

  it("shows how many run, with a label a screen reader can use", async () => {
    await setup([row({}), row({ id: "cmd-2", toolCallId: "call_2" })]);
    expect(screen.getByTestId(`${BUTTON}-count`).textContent).toBe("2");
    expect(screen.getByTestId(BUTTON).getAttribute("aria-label")).toBe(
      "2 running commands. Show commands",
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
      "1 command ended. Show commands",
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
    const before = stateLabelSpy.mock.calls.length;
    const time = () =>
      within(screen.getByTestId("command-row-cmd-2")).getByTestId(
        "command-time",
      ).textContent;
    const t0 = time();
    // Real time: the clock is one setInterval of 1 s
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2300));
    });
    expect(time()).not.toBe(t0);
    expect(stateLabelSpy.mock.calls.length).toBe(before);
  });
});
