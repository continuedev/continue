import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { LoopQuestion, LoopState, TaskPlan } from "core";
import {
  createLoop,
  endReplan,
  enterWait,
  startReplan,
  stopLoop,
} from "core/util/loopMode";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { useAppSelector } from "../../redux/hooks";
import {
  newSession,
  setLoop,
  setPlanFile,
  setTaskPlan,
} from "../../redux/slices/sessionSlice";
import { switchSession } from "../../redux/sessions/runtimesSlice";
import { setupStore } from "../../redux/store";
import { startLoopFromPaletteThunk } from "../../redux/thunks/paletteCommands";
import { renderWithProviders } from "../../util/test/render";
import { resetAnnouncer } from "../a11y/announcer";
import { LoopStatusLine } from "./LoopStatusLine";
import { NeedsYouTray } from "./NeedsYouTray";

const renders = vi.hoisted(() => ({ icon: 0 }));
vi.mock("./LoopStateIcon", async (original) => {
  const real = await original<typeof import("./LoopStateIcon")>();
  return {
    LoopStateIcon: (props: Parameters<typeof real.LoopStateIcon>[0]) => {
      renders.icon++;
      return real.LoopStateIcon(props);
    },
  };
});

const PLAN = {
  items: [
    { id: "1", text: "Pick the grammar", status: "pending" },
    { id: "2", text: "Write the lexer", status: "pending" },
  ],
  updatedAt: "2026-12-24T10:00:00Z",
} as TaskPlan;
const NEW_PLAN = {
  ...PLAN,
  items: [...PLAN.items, { id: "3", text: "Docs", status: "pending" }],
} as TaskPlan;

const PLAN_URI = "file:///ws/.continuous/plans/p.md";

function question(over: Partial<LoopQuestion> = {}): LoopQuestion {
  return {
    id: "q1",
    itemId: "1",
    question: "Which database?",
    kind: "blocking",
    options: ["SQLite", "Postgres"],
    askedAt: "2026-12-24T10:00:00Z",
    ...over,
  };
}

const base = (): LoopState =>
  createLoop(PLAN, { now: new Date(), sessionTokens: 0, autonomy: "auto" });

const waitingLoop = (q: LoopQuestion = question()): LoopState => {
  const loop = base();
  return enterWait(
    {
      ...loop,
      questions: [q],
      items: loop.items.map((i) =>
        i.id === "1" ? { ...i, status: "waiting" as const } : i,
      ),
    },
    new Date(),
  );
};

const awaitingLoop = (): LoopState =>
  endReplan(
    startReplan(base(), 0, new Date(), {
      plan: PLAN,
      checkIn: "due",
      file: { uri: PLAN_URI, markdown: "the old plan" },
    }),
    NEW_PLAN,
    new Date(),
  ).loop;

const roundsStopped = (): LoopState =>
  stopLoop({ ...base(), round: 5 }, "rounds", "limit");

async function setup(loop: LoopState) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  const view = await renderWithProviders(<Both />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {
    store.dispatch(newSession());
    store.dispatch(setTaskPlan(NEW_PLAN));
    store.dispatch(setPlanFile(PLAN_URI));
    store.dispatch(setLoop(loop));
  });
  return { ...view, store, ideMessenger };
}

/** The status line and the tray, fed from the store as the chat feeds them. */
function Both() {
  const loop = useAppSelector((s) => s.session.loop);
  const taskPlan = useAppSelector((s) => s.session.taskPlan);
  if (!loop) return null;
  return (
    <>
      <LoopStatusLine
        loop={loop}
        taskPlan={taskPlan}
        settingsOpen={false}
        onToggleSettings={() => {}}
      />
      <NeedsYouTray />
    </>
  );
}

afterEach(() => {
  vi.useRealTimers();
  resetAnnouncer();
});

describe("Go on with defaults", () => {
  it("states the default and goes on with it", async () => {
    const { store } = await setup(waitingLoop());
    const button = screen.getByTestId("needs-you-defaults");
    expect(button.textContent).toBe("Go on with defaults");
    const described = document.getElementById(
      button.getAttribute("aria-describedby")!,
    )!;
    expect(described.textContent).toContain(
      `q1 (item 1): "SQLite" (the agent's first option)`,
    );
    await act(async () => fireEvent.click(button));
    const loop = store.getState().session.loop!;
    expect(loop.status).toBe("running");
    expect(loop.answers.map((a) => a.text)).toEqual(["SQLite"]);
  });

  it("is absent where no safe default exists", async () => {
    await setup(
      waitingLoop(question({ kind: "approval", options: undefined })),
    );
    expect(screen.queryByTestId("needs-you-defaults")).toBeNull();
  });
});

describe("Reject a re-plan", () => {
  it("says what it does and restores the previous plan and file", async () => {
    const { store, ideMessenger } = await setup(awaitingLoop());
    const written: [string, string][] = [];
    ideMessenger.ide.writeFile = async (uri, text) => {
      written.push([uri, text]);
    };
    const button = screen.getByTestId("needs-you-reject-plan");
    expect(button.textContent).toBe("Reject");
    expect(
      document.getElementById(button.getAttribute("aria-describedby")!)!
        .textContent,
    ).toBe(
      "Reject keeps the previous plan. The loop runs item 1 (Pick the grammar) and then stops. The plan file goes back to what it was before the re-plan.",
    );
    await act(async () => fireEvent.click(button));
    const state = store.getState().session;
    expect(state.loop?.status).toBe("running");
    expect(state.loop?.lastItemId).toBe("1");
    expect(state.taskPlan?.items.map((i) => i.id)).toEqual(["1", "2"]);
    expect(written).toEqual([[PLAN_URI, "the old plan"]]);
  });

  it("keeps the card and says what to do when the file cannot be written", async () => {
    const { store, ideMessenger } = await setup(awaitingLoop());
    ideMessenger.ide.writeFile = async () => {
      throw new Error("EACCES");
    };
    await act(async () =>
      fireEvent.click(screen.getByTestId("needs-you-reject-plan")),
    );
    expect(store.getState().session.loop?.status).toBe("awaiting_plan");
    expect(screen.getByTestId("needs-you-reject-error").textContent).toBe(
      "The plan file could not be restored (EACCES). Make it writable and Reject again, or Accept plan, or Stop.",
    );
  });
});

describe("Reject a re-plan without a copy of the plan file", () => {
  const without = (file?: { uri: string }): LoopState =>
    endReplan(
      startReplan(base(), 0, new Date(), {
        plan: PLAN,
        checkIn: "due",
        ...(file ? { file } : {}),
      }),
      NEW_PLAN,
      new Date(),
    ).loop;

  async function reject(loop: LoopState, current = PLAN_URI) {
    const view = await setup(loop);
    await act(async () => view.store.dispatch(setPlanFile(current)));
    const written: string[] = [];
    view.ideMessenger.ide.writeFile = async (uri) => {
      written.push(uri);
    };
    const button = screen.getByTestId("needs-you-reject-plan");
    const said = document.getElementById(
      button.getAttribute("aria-describedby")!,
    )!.textContent;
    await act(async () => fireEvent.click(button));
    const state = view.store.getState().session;
    expect(state.loop?.status).toBe("running");
    expect(written).toEqual([]);
    return { said, planFile: state.planFile };
  }

  it("stops using the file the re-plan made when there was none", async () => {
    const { said, planFile } = await reject(without());
    expect(planFile).toBeUndefined();
    expect(said).toContain(
      "There was no plan file before the re-plan: the file it wrote stays on disk with the new plan, and the loop stops using it.",
    );
  });

  it("stops using a file it could not read and the re-plan overwrote", async () => {
    const { said, planFile } = await reject(without({ uri: PLAN_URI }));
    expect(planFile).toBeUndefined();
    expect(said).toContain("it still holds the new plan");
  });

  it("goes back to an unread file the re-plan did not write", async () => {
    const { said, planFile } = await reject(
      without({ uri: PLAN_URI }),
      "file:///ws/.continuous/plans/p-2.md",
    );
    expect(planFile).toBe(PLAN_URI);
    expect(said).toContain("could not be read before the re-plan");
  });
});

describe("resume after a rounds stop", () => {
  it("offers a higher limit, showing the current one", async () => {
    const { store } = await setup(roundsStopped());
    expect(screen.queryByTestId("loop-resume")).toBeNull();
    const form = screen.getByTestId("loop-rounds-raise");
    expect(form.textContent).toContain("Rounds limit: 5, all used");
    const input = screen.getByTestId("loop-rounds-new") as HTMLInputElement;
    expect(input.value).toBe("10");
    await act(async () => fireEvent.change(input, { target: { value: "7" } }));
    await act(async () => fireEvent.submit(form));
    const loop = store.getState().session.loop!;
    expect(loop.status).toBe("running");
    expect(loop.budget.maxRounds).toBe(7);
  });

  it("refuses a limit that is used up, saying what to choose", async () => {
    const { store } = await setup(roundsStopped());
    await act(async () =>
      fireEvent.change(screen.getByTestId("loop-rounds-new"), {
        target: { value: "5" },
      }),
    );
    await act(async () =>
      fireEvent.submit(screen.getByTestId("loop-rounds-raise")),
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "5 rounds are used: choose a limit from 6 to 50.",
    );
    expect(store.getState().session.loop?.status).toBe("stopped");
  });

  it("is not resumed into the same limit by the palette", async () => {
    const { store } = await setup(roundsStopped());
    await act(async () => {
      expect(await store.dispatch(startLoopFromPaletteThunk()).unwrap()).toBe(
        "needs-limit",
      );
    });
    expect(store.getState().session.loop?.status).toBe("stopped");
  });
});

describe("the waiting row", () => {
  it("says what the loop waits for and for how long", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await setup(waitingLoop());
    const row = screen.getByTestId("loop-waiting-row");
    expect(row.textContent).toBe("Waiting for your answer to q1 · 0s");
    await act(async () => vi.advanceTimersByTime(125_000));
    expect(row.textContent).toBe("Waiting for your answer to q1 · 2m");
  });

  it("is reserved whether or not the loop waits, so nothing moves", async () => {
    const { store } = await setup({ ...base(), status: "running" });
    const running = screen.getByTestId("loop-activity-row");
    expect(running.className).toContain("h-4");
    await act(async () => {
      store.dispatch(setLoop(waitingLoop()));
    });
    expect(screen.getByTestId("loop-activity-row")).toBe(running);
  });

  it("redraws only its clock as time passes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await setup(waitingLoop());
    const before = renders.icon;
    await act(async () => vi.advanceTimersByTime(120_000));
    expect(screen.getByTestId("loop-wait-clock").textContent).toBe("2m");
    expect(renders.icon).toBe(before);
  });
});

describe("a chat left while its tray's button still works", () => {
  /** The loop of "A" on screen, in a chat with messages, so leaving keeps it */
  async function inChat(loop: LoopState) {
    const view = await setup(loop);
    const { store } = view;
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "A",
          title: "A",
          workspaceDirectory: "",
          mode: "plan",
          history: [
            { message: { role: "user", content: "go" }, contextItems: [] },
          ],
        }),
      );
      store.dispatch(setTaskPlan(NEW_PLAN));
      store.dispatch(setPlanFile(PLAN_URI));
      store.dispatch(setLoop(loop));
    });
    const leave = () => store.dispatch(switchSession({ to: "B" }));
    const left = () => store.getState().runtimes.parked["A"];
    const shown = () => store.getState().session;
    const untouched = () => {
      expect(shown().id).toBe("B");
      expect(shown().loop).toBeUndefined();
      expect(shown().taskPlan).toBeUndefined();
      expect(shown().planFile).toBeUndefined();
      expect(shown().mode).toBe("plan");
    };
    return { ...view, leave, left, untouched };
  }

  it("Accept plan starts the round in its own chat", async () => {
    const s = await inChat(awaitingLoop());
    let answer = () => {};
    const file = new Promise<string>((_, fail) => {
      // The to-dos are then the ones the chat has
      answer = () => fail(new Error("not readable"));
    });
    s.ideMessenger.ide.readFile = () => file;
    await act(async () =>
      fireEvent.click(screen.getByTestId("needs-you-accept-plan")),
    );
    await act(async () => {
      s.leave();
      answer();
    });
    await waitFor(() => expect(s.left()?.loop?.status).toBe("running"));
    s.untouched();
    expect(s.left()?.mode).toBe("agent");
  });

  it("Reject goes back to the plan of its own chat", async () => {
    const s = await inChat(awaitingLoop());
    let written = () => {};
    s.ideMessenger.ide.writeFile = () => new Promise((r) => (written = r));
    await act(async () =>
      fireEvent.click(screen.getByTestId("needs-you-reject-plan")),
    );
    await act(async () => {
      s.leave();
      written();
    });
    s.untouched();
    expect(s.left()?.loop?.status).toBe("running");
    expect(s.left()?.taskPlan?.items.map((i) => i.id)).toEqual(["1", "2"]);
  });

  it("Use recommended answers every question of its own chat", async () => {
    const options = ["SQLite (recommended)", "Postgres"];
    const loop = waitingLoop(question({ options }));
    loop.questions = [
      ...loop.questions,
      question({ id: "q2", question: "Which cache?", options }),
    ];
    const s = await inChat(loop);
    await act(async () => {
      fireEvent.click(screen.getByTestId("needs-you-use-recommended"));
      s.leave();
    });
    s.untouched();
    expect(s.left()?.loop?.answers.map((a) => a.questionId)).toEqual([
      "q1",
      "q2",
    ]);
  });
});
