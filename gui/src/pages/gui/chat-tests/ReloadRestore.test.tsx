import {
  act,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { LoopState, Session } from "core";
import type { SessionSwitch } from "core/util/sessionSwitch";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Route, Routes } from "react-router-dom";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  getAnnouncement,
  resetAnnouncer,
} from "../../../components/a11y/announcer";
import Layout from "../../../components/Layout";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { reachPause } from "../../../redux/sessions/runControl";
import { switchSession } from "../../../redux/sessions/runtimesSlice";
import {
  selectRuntime,
  selectScopedRoot,
  withSession,
} from "../../../redux/sessions/scope";
import { selectLiveStatus } from "../../../redux/sessions/sessionView";
import { updateConfig } from "../../../redux/slices/configSlice";
import {
  newSession,
  setActive,
  setLoop,
  submitEditorAndInitAtIndex,
  updateHistoryItemAtIndex,
} from "../../../redux/slices/sessionSlice";
import { resetSessionDeltaState } from "../../../redux/util/sessionDelta";
import {
  checkpointSession,
  saveCurrentSession,
} from "../../../redux/thunks/session";
import { addAndSelectMockLlm } from "../../../util/test/config";
import { renderWithProviders } from "../../../util/test/render";
import { scriptTurns } from "../../../util/test/sessions";
import { sendInputWithMockedResponse } from "../../../util/test/utils";
import { Chat } from "../Chat";

/*
 * What a window says after a reload about the chats that went on off screen,
 * and Resume for them (plans/design/session-runtime.md, section 4.5). The
 * sessions are on disk, behind core's own HistoryManager and its leases. A
 * reload here is a page that ends without a word and a new store on what it
 * left in core's files. A kill leaves nothing in the webview's storage, and the
 * lease of a process that is gone.
 */

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 40_000 });

type HistoryModule = typeof import("core/util/history");
type Manager = InstanceType<HistoryModule["HistoryManager"]>;
let HistoryManager: HistoryModule["HistoryManager"];
let root: string;
let leases: string;
let resetOwnLease: () => void;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "reload-restore-"));
  process.env.CONTINUE_GLOBAL_DIR = root;
  ({ HistoryManager } = await import("core/util/history"));
  const lease = await import("core/util/sessionLeases");
  leases = lease.leaseDir();
  resetOwnLease = lease.resetOwnLease;
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const HERE = "file:///Users/user/workspace1";
/** What the editor says is open */
let dirs = [HERE];
/** The setting for how sessions are kept on disk: a log, or one JSON file */
let sessionLog = true;
let manager: Manager;
beforeEach(() => {
  sessionLog = true;
  localStorage.clear();
  resetSessionDeltaState();
  resetAnnouncer();
  resetOwnLease();
  fs.rmSync(leases, { recursive: true, force: true });
  fs.rmSync(path.join(root, "sessions"), { recursive: true, force: true });
  dirs = [HERE];
  manager = new HistoryManager();
  manager.setSessionLog(sessionLog);
});

const text = (t: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: t }] }],
});
const session = (id: string, title = id): Session =>
  ({
    sessionId: id,
    title,
    workspaceDirectory: HERE,
    history: [
      {
        message: { id: "u", role: "user", content: `ask ${id}` },
        contextItems: [],
        editorState: text(`ask ${id}`),
      },
      {
        message: { id: "a", role: "assistant", content: `part of ${id}` },
        contextItems: [],
      },
    ],
  }) as unknown as Session;

const call = (status: string, extra: object = {}) => ({
  toolCallId: "c",
  toolCall: {
    id: "c",
    type: "function",
    function: { name: "run_terminal_command", arguments: '{"command":"ls"}' },
  },
  parsedArgs: { command: "ls" },
  status,
  ...extra,
});

/** One page of the window: the real save, load, status and lease paths */
async function page(
  setting: SessionSwitch | undefined = "keep",
  ui: object = {},
  /** config.yaml does not load until the editor sends it again */
  configFails = false,
) {
  const ide = new MockIdeMessenger();
  const answer = ide.responseHandlers as Record<string, unknown>;
  const on = (type: string, handler: (data: any) => unknown) => {
    answer[type] = async (data: unknown) => handler(data);
  };
  on("history/list", () => manager.list({}));
  // As core answers a window: read, and not marked as open
  on(
    "history/load",
    ({ id }) => manager.loadWithStatus(id, { markOpen: false }).session,
  );
  on("history/save", (data) => manager.save(data));
  on("history/saveDelta", (data) => manager.saveDelta(data));
  on("history/lookup", (which) => manager.lookup(which));
  on("history/open", ({ id }) => manager.openSession(id));
  on("history/close", ({ id }) => manager.closeSession(id));
  on("history/closeOthers", ({ keep }) => manager.closeOtherSessions(keep));
  on("history/setRunFields", (data) =>
    data.onlyLeftOver
      ? manager.correctLeftOverStatus(data.id, data.fields)
      : manager.setLiveStatus(data.id, data.fields, data.backgroundUpTo),
  );
  on("getWorkspaceDirs", () => dirs);
  on("audit/timer", () => undefined);
  on("llm/compileChat", ({ messages }) => ({
    compiledChatMessages: messages,
    didPrune: false,
    contextPercentage: 0.1,
  }));
  const config = (ide.responses as any)["config/getSerializedProfileInfo"];
  (ide.responses as any)["config/getSerializedProfileInfo"] = {
    ...config,
    result: {
      ...config.result,
      ...(configFails && { configLoadInterrupted: true }),
      config: {
        ...config.result.config,
        ui: { ...ui, sessionsOnSwitch: setting },
      },
    },
  };
  const streams = vi.spyOn(ide, "llmStreamChat");
  const requests = vi.spyOn(ide, "request");
  const rendered = await renderWithProviders(
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Chat />} />
      </Route>
    </Routes>,
    { mockIdeMessenger: ide },
  );
  const { store } = rendered;
  const dispatch = (action: any) =>
    act(async () => {
      await store.dispatch(action);
    });
  if (configFails) await settled();
  await act(async () => addAndSelectMockLlm(store, ide));
  const cfg = store.getState().config.config;
  await dispatch(
    updateConfig({ ...cfg, ui: { ...ui, sessionsOnSwitch: setting } }),
  );
  return {
    ...rendered,
    ide,
    streams,
    requests,
    dispatch,
    inChat: (id: string, action: any) =>
      dispatch(withSession(id, (d) => d(action))),
    status: (id: string) => selectLiveStatus(store.getState(), id),
    runtime: (id: string) => selectRuntime(store.getState(), id),
    shown: () => store.getState().session.id,
  };
}
type Page = Awaited<ReturnType<typeof page>>;

/** Loads chats and leaves the last one on screen, the others behind it */
async function show(p: Page, ...ids: string[]) {
  for (const id of ids) await p.dispatch(switchSession({ load: session(id) }));
}
const save = (p: Page, id: string) =>
  p.inChat(
    id,
    saveCurrentSession({ openNewSession: false, generateTitle: false }),
  );

/** A turn under way in it, saved as a turn is while it runs */
async function work(p: Page, id: string) {
  await save(p, id);
  await p.inChat(id, setActive());
  await act(() =>
    checkpointSession(() => selectScopedRoot(p.store.getState(), id), p.ide),
  );
}

const readLeases = () =>
  fs.existsSync(leases)
    ? fs
        .readdirSync(leases)
        .filter((f) => f !== "other.json")
        .map((f) => JSON.parse(fs.readFileSync(path.join(leases, f), "utf8")))
    : [];
function writeLease(lease: object) {
  const file = path.join(leases, "other.json");
  fs.mkdirSync(leases, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(lease));
  return () => fs.rmSync(file, { force: true });
}
/** The id of a process that has ended */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

/** The page ends as it is: what it does while it is taken down is undone */
async function end(p: Page, killed = false) {
  await manager.flush();
  const kept = { ...localStorage } as Record<string, string>;
  const list = fs.readFileSync(path.join(root, "sessions", "sessions.json"));
  p.unmount();
  await manager.flush();
  fs.writeFileSync(path.join(root, "sessions", "sessions.json"), list);
  localStorage.clear();
  for (const [key, value] of Object.entries(kept)) {
    localStorage.setItem(key, value);
  }
  // The extension host ends too
  resetOwnLease();
  fs.rmSync(leases, { recursive: true, force: true });
  if (killed) {
    localStorage.clear();
    const open = manager.list({}).map((s) => s.sessionId);
    writeLease({
      pid: deadPid(),
      host: os.hostname(),
      sessions: Object.fromEntries(open.map((id) => [id, Date.now()])),
      open,
    });
  }
  resetSessionDeltaState();
  manager = new HistoryManager();
  manager.setSessionLog(sessionLog);
}
async function reload(p: Page, ...args: Parameters<typeof page>) {
  await end(p);
  return page(...args);
}

/** Another window of this machine has the chat open, or only read it once */
function openInAnotherWindow(id: string, open = [id]) {
  return writeLease({
    pid: process.ppid,
    host: os.hostname(),
    sessions: { [id]: Date.now() },
    open,
  });
}

const box = () => screen.findByTestId("stopped-chats");
const noBox = () =>
  expect(screen.queryByTestId("stopped-chats")).not.toBeInTheDocument();
const button = (name: string) => screen.getByRole("button", { name });
/** The chats core holds a mark of, for any workspace */
const marked = () =>
  manager
    .list({})
    .filter((s) => s.background)
    .map((s) => s.sessionId);
/** Long enough for a start to have looked */
const settled = () => act(() => new Promise((r) => setTimeout(r, 300)));

/** "alpha" works behind "beta" when the page ends */
async function alphaWorked(...args: Parameters<typeof page>) {
  const p = await page(...args);
  await show(p, "alpha", "beta");
  await work(p, "alpha");
  return reload(p, ...args);
}

describe("a chat that worked off screen", () => {
  it("is named after the reload, goes on in the background when resumed, and is not named again", async () => {
    const first = await page();
    const [held] = scriptTurns(first.ide, [
      { prompt: "write the tests", reply: "Here is half" },
    ]);
    await sendInputWithMockedResponse(first.ide, "write the tests", []);
    await waitFor(() => expect(held.started()).toBe(true));
    const id = first.shown();
    await waitFor(() =>
      expect(first.runtime(id)?.history.at(-1)?.message.content).toBe(
        "Here is half",
      ),
    );
    await first.dispatch(switchSession({ load: session("beta") }));
    // Saved as any chat that is left at work
    const { afterParking } = await import("../../../redux/sessions/switch");
    await first.dispatch(afterParking(id, "keep"));
    await waitFor(() =>
      expect(manager.list({}).map((s) => s.sessionId)).toContain(id),
    );

    const p = await reload(first);
    expect(await box()).toHaveTextContent(
      "“write the tests” was working when the window reloaded or closed.",
    );
    await settled();
    // Nothing starts by itself
    expect(p.streams).not.toHaveBeenCalled();
    expect(p.runtime(id)).toBeUndefined();
    // History and the tabs say Stopped, not Was working
    expect(manager.lookup({ ids: [id] })[0].entry.status).toBe("stopped");

    const onScreen = p.shown();
    p.ide.chatResponse = [{ role: "assistant", content: " and the rest" }];
    const resume = button("Resume “write the tests”");
    resume.focus();
    await p.user.keyboard("{Enter}");
    await waitFor(() => expect(p.streams).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(p.status(id)).toBe("done"));
    expect(p.shown()).toBe(onScreen);
    const said = p.runtime(id)!.history.map((h) => h.message.content);
    expect(said).toContain("Here is half");
    expect(said.at(-1)).toBe(" and the rest");
    noBox();

    const again = await reload(p);
    await settled();
    noBox();
    expect(again.streams).not.toHaveBeenCalled();
  });

  it("comes back on the next reload until it is dealt with, and Dismiss is for good", async () => {
    const second = await alphaWorked();
    await box();
    const third = await reload(second);
    await box();
    expect(marked()).toEqual(["alpha"]);
    fireEvent.click(button("Dismiss"));
    noBox();
    expect(marked()).toEqual([]);
    await reload(third);
    await settled();
    noBox();
    // It is still in History
    expect(manager.list({}).map((s) => s.sessionId)).toContain("alpha");
  });

  it("Open shows it and starts nothing", async () => {
    const p = await alphaWorked();
    await box();
    fireEvent.click(button("Open “alpha”"));
    await waitFor(() => expect(p.shown()).toBe("alpha"));
    noBox();
    await settled();
    expect(p.streams).not.toHaveBeenCalled();
    expect(marked()).toEqual([]);
  });

  it("has its tab back, as stopped, with the tabs setting on", async () => {
    await alphaWorked("keep", { showSessionTabs: true });
    await box();
    expect(
      await screen.findByRole("button", { name: "alpha, Stopped" }),
    ).toBeInTheDocument();
  });

  it("is not named when its reply ended before the page did", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    await save(first, "alpha");
    await first.inChat("alpha", setActive());
    expect(marked()).toEqual(["alpha"]);
    const { setInactive } = await import("../../../redux/slices/sessionSlice");
    await first.inChat("alpha", setInactive());
    expect(marked()).toEqual([]);
    await reload(first);
    await settled();
    noBox();
  });
});

describe("what each chat was doing", () => {
  it("an approval: the call still waits, a lapsed countdown does not answer it, and nothing is sent", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    await first.inChat(
      "alpha",
      updateHistoryItemAtIndex({
        index: 1,
        updates: {
          toolCallStates: [call("generated")],
        },
      } as any),
    );
    await save(first, "alpha");
    await end(first);
    // A countdown that ran out while the window was closed, and would run the call
    const file = manager.load("alpha");
    file.history[1].toolCallStates![0].askTimer = {
      startedAt: 1,
      seconds: 5,
      proposed: "allow",
    };
    // Saved in the middle of its turn, beside a call that ran
    file.history[1].interrupted = "reloaded";
    await manager.save(file);
    await manager.flush();
    const p = await page();
    expect(await box()).toHaveTextContent(
      "“alpha” was waiting for your approval",
    );
    fireEvent.click(button("Resume “alpha”"));
    await waitFor(() =>
      expect(screen.getByTestId("hidden-session-waiting")).toHaveTextContent(
        "“alpha” is waiting for your approval.",
      ),
    );
    await settled();
    expect(p.status("alpha")).toBe("needs-you");
    expect(p.streams).not.toHaveBeenCalled();
    expect(
      p.requests.mock.calls.filter(([type]) => type === "tools/call"),
    ).toEqual([]);
    noBox();
  });

  it("tools that ran are not run again", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    await first.inChat(
      "alpha",
      updateHistoryItemAtIndex({
        index: 1,
        updates: {
          message: {
            id: "a",
            role: "assistant",
            content: "",
            toolCalls: [call("done").toolCall],
          },
          toolCallStates: [
            call("done", {
              output: [{ name: "o", description: "", content: "a.txt" }],
            }),
          ],
        },
      } as any),
    );
    await work(first, "alpha");
    await first.inChat("alpha", reachPause({ at: 5, resumeAs: "after-tools" }));
    const { setInactive } = await import("../../../redux/slices/sessionSlice");
    await first.inChat("alpha", setInactive());
    expect(first.status("alpha")).toBe("paused");

    const p = await reload(first);
    expect(await box()).toHaveTextContent("“alpha” was paused");
    fireEvent.click(button("Resume “alpha”"));
    await waitFor(() => expect(p.streams).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(p.status("alpha")).toBe("done"));
    expect(
      p.requests.mock.calls.filter(([type]) => type === "tools/call"),
    ).toEqual([]);
  });

  it("a turn that was not saved while it ran: Resume says so, starts nothing, and leaves Open", async () => {
    sessionLog = false;
    manager.setSessionLog(false);
    const p = await alphaWorked();
    expect(await box()).toHaveTextContent("“alpha” was working");
    fireEvent.click(button("Resume “alpha”"));
    const said =
      "“alpha” was cut off when the window reloaded or closed. Its last turn was not saved, so it cannot be resumed.";
    await waitFor(() =>
      expect(screen.getByTestId("stopped-chats")).toHaveTextContent(said),
    );
    expect(getAnnouncement("polite").text).toContain(said);
    expect(screen.queryByRole("button", { name: "Resume “alpha”" })).toBeNull();
    expect(button("Open “alpha”")).toBeInTheDocument();
    expect(p.streams).not.toHaveBeenCalled();
    expect(p.runtime("alpha")).toBeUndefined();
  });

  it("a turn that was not saved, after one the person had stopped: Resume does not carry on the stopped one", async () => {
    sessionLog = false;
    manager.setSessionLog(false);
    const first = await page();
    const stopped = session("alpha");
    stopped.history[1].interrupted = "stopped";
    await first.dispatch(switchSession({ load: stopped }));
    await show(first, "beta");
    await save(first, "alpha");
    await first.inChat(
      "alpha",
      submitEditorAndInitAtIndex({
        index: 2,
        editorState: text("something else"),
      }),
    );
    await first.inChat("alpha", setActive());
    await act(() =>
      checkpointSession(
        () => selectScopedRoot(first.store.getState(), "alpha"),
        first.ide,
      ),
    );
    const p = await reload(first);
    await box();
    expect(manager.load("alpha").history).toHaveLength(2);
    fireEvent.click(button("Resume “alpha”"));
    await waitFor(() =>
      expect(screen.getByTestId("stopped-chats")).toHaveTextContent(
        "Its last turn was not saved, so it cannot be resumed.",
      ),
    );
    expect(p.streams).not.toHaveBeenCalled();
    expect(p.runtime("alpha")).toBeUndefined();
  });

  it("a loop: only Open, and it does not take a step", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    const loop = {
      version: 1,
      goal: "g",
      status: "stopped",
      items: [],
      rounds: 0,
    } as unknown as LoopState;
    await first.inChat("alpha", setLoop(loop));
    await save(first, "alpha");
    await act(async () => {
      first.store.dispatch(
        withSession("alpha", (d) =>
          d(setLoop({ ...loop, status: "waiting" })),
        ) as never,
      );
    });
    const p = await reload(first);
    expect(await box()).toHaveTextContent("“alpha” had a loop under way");
    expect(screen.queryByRole("button", { name: "Resume “alpha”" })).toBeNull();
    expect(button("Open “alpha”")).toBeInTheDocument();
    await settled();
    expect(p.streams).not.toHaveBeenCalled();
  });
});

describe("several chats", () => {
  it("are one list, and Resume all carries each on", async () => {
    const first = await page();
    await show(first, "alpha", "gamma", "beta");
    for (const id of ["alpha", "gamma"]) {
      await work(first, id);
    }
    const p = await reload(first);
    const list = await box();
    expect(list).toHaveTextContent(
      "2 chats in the background had something under way when the window reloaded or closed.",
    );
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.querySelector("span")?.textContent),
    ).toEqual(["“gamma” was working.", "“alpha” was working."]);
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual([
      "Resume all 2 chats",
      "Dismiss",
      "Resume “gamma”",
      "Open “gamma”",
      "Resume “alpha”",
      "Open “alpha”",
    ]);

    // One resumed from the keyboard leaves the keyboard in the list
    const one = button("Resume “gamma”");
    one.focus();
    await p.user.keyboard("{Enter}");
    await waitFor(() => expect(p.streams).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(getAnnouncement("polite").text).toBe(
        "“gamma” goes on in the background.",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("stopped-chats")).toContainElement(
        document.activeElement as HTMLElement,
      ),
    );
    expect(screen.queryByText("Resume all")).toBeNull();
  });

  it("Resume all starts them all and leaves the chat on screen", async () => {
    const first = await page();
    await show(first, "alpha", "gamma", "beta");
    for (const id of ["alpha", "gamma"]) {
      await work(first, id);
    }
    const p = await reload(first);
    await box();
    const onScreen = p.shown();
    fireEvent.click(button("Resume all 2 chats"));
    await waitFor(() => expect(p.streams).toHaveBeenCalledTimes(2));
    expect(getAnnouncement("polite").text).toBe(
      "2 chats go on in the background.",
    );
    await waitFor(() => expect(p.status("alpha")).toBe("done"));
    await waitFor(() => expect(p.status("gamma")).toBe("done"));
    expect(p.shown()).toBe(onScreen);
    noBox();
  });
});

describe("what became of a chat meanwhile", () => {
  it("open in another window: not offered until that window lets go", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    await work(first, "alpha");
    await end(first);
    const close = openInAnotherWindow("alpha");
    await page();
    await settled();
    noBox();
    expect(manager.lookup({ ids: ["alpha"] })[0].entry.status).toBe("working");
    close();
    await box();
  });

  it("only read once by a window that has another chat open: offered, and Resume goes on", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    await work(first, "alpha");
    await end(first);
    openInAnotherWindow("alpha", ["its-own-chat"]);
    const p = await page();
    await box();
    expect(manager.lookup({ ids: ["alpha"] })[0].entry.status).toBe("stopped");
    fireEvent.click(button("Resume “alpha”"));
    await waitFor(() => expect(p.streams).toHaveBeenCalledTimes(1));
  });

  it("opened in another window after it was listed: Resume refuses and says why", async () => {
    const p = await alphaWorked();
    await box();
    openInAnotherWindow("alpha");
    fireEvent.click(button("Resume “alpha”"));
    await waitFor(() =>
      expect(
        within(screen.getByTestId("stopped-chats")).getByRole("alert"),
      ).toHaveTextContent(
        "“alpha” is open in another window or terminal, so it was not resumed here.",
      ),
    );
    expect(p.runtime("alpha")).toBeUndefined();
    expect(p.streams).not.toHaveBeenCalled();
    // It stays in the list: that window may let go of it untouched
    expect(button("Open “alpha”")).toBeInTheDocument();
    expect(marked()).toEqual(["alpha"]);
    // And this window does not keep it open
    expect(readLeases().flatMap((l) => l.open)).not.toContain("alpha");
  });

  it.each([
    ["trashed", () => manager.trash("alpha")],
    ["archived", () => manager.setArchived("alpha", true)],
    [
      "finished elsewhere",
      () =>
        manager.setLiveStatus("alpha", {
          status: "done",
          statusAt: Date.now() + 1000,
        }),
    ],
  ])("%s: not offered", async (_name, change) => {
    const first = await page();
    await show(first, "alpha", "beta");
    await work(first, "alpha");
    await end(first);
    await change();
    await manager.flush();
    await page();
    await settled();
    noBox();
    expect(marked()).toEqual([]);
  });

  it("archived in another window after it was listed: gone with the next list", async () => {
    const p = await alphaWorked();
    await box();
    manager.setArchived("alpha", true);
    const { refreshSessionMetadata } =
      await import("../../../redux/thunks/session");
    await p.dispatch(refreshSessionMetadata({}));
    await waitFor(noBox);
  });

  it("a window of another folder says nothing, and leaves it for its own", async () => {
    const first = await page();
    await show(first, "alpha", "beta");
    await work(first, "alpha");
    await end(first);
    dirs = ["file:///Users/user/other"];
    await page();
    await settled();
    noBox();
    expect(marked()).toEqual(["alpha"]);
  });
});

it("a config that loads only later still brings the chats up", async () => {
  const first = await page();
  await show(first, "alpha", "beta");
  await work(first, "alpha");
  await reload(first, "keep", {}, true);
  await box();
});

/** The editor is killed: no localStorage write reached the disk */
async function kill(p: Page, ...args: Parameters<typeof page>) {
  await end(p, true);
  return page(...args);
}
/** The first turn of a new chat, cut off in its reply */
async function firstReply(p: Page) {
  const [held] = scriptTurns(p.ide, [
    { prompt: "write the tests", reply: "Here is half" },
  ]);
  await sendInputWithMockedResponse(p.ide, "write the tests", []);
  await waitFor(() => expect(held.started()).toBe(true));
  const id = p.shown();
  await waitFor(() =>
    expect(p.runtime(id)?.history.at(-1)?.message.content).toBe("Here is half"),
  );
  return id;
}
const entry = (id: string) => manager.lookup({ ids: [id] })[0]?.entry;

describe.each([
  ["log", true],
  ["json", false],
])("after the editor was killed, with %s storage", (_name, log) => {
  beforeEach(() => {
    sessionLog = log;
    manager.setSessionLog(log);
  });

  const waits = async (p: Page) => {
    await p.inChat(
      "alpha",
      updateHistoryItemAtIndex({
        index: 1,
        updates: { toolCallStates: [call("generated")] },
      } as any),
    );
  };
  const cases: [string, string, (p: Page) => Promise<void>][] = [
    ["worked", "working", (p) => p.inChat("alpha", setActive())],
    ["waited for approval", "waiting for your approval", waits],
    [
      "was paused",
      "paused",
      async (p) => {
        await p.inChat("alpha", setActive());
        await p.inChat("alpha", reachPause({ at: 5, resumeAs: "request" }));
        const { setInactive } =
          await import("../../../redux/slices/sessionSlice");
        await p.inChat("alpha", setInactive());
      },
    ],
    [
      "was queued",
      "waiting its turn to ask the model",
      async (p) => {
        const { waitForSlot } = await import("../../../redux/sessions/slots");
        await p.inChat("alpha", setActive());
        await p.inChat("alpha", waitForSlot({ since: 1 }));
      },
    ],
  ];
  it.each(cases)("a chat that %s is named", async (_what, words, act) => {
    const first = await page();
    await show(first, "alpha", "beta");
    await save(first, "alpha");
    await act(first);
    const p = await kill(first);
    expect(await box()).toHaveTextContent(`“alpha” was ${words}`);
    await settled();
    expect(p.streams).not.toHaveBeenCalled();
    expect(entry("alpha").status).toBe(
      words === "waiting for your approval" ? "needs-you" : "stopped",
    );
    // Once dealt with it does not come back, from anywhere
    fireEvent.click(button("Dismiss"));
    await waitFor(() => expect(marked()).toEqual([]));
    await kill(p);
    await settled();
    noBox();
  });

  it("a chat in its first reply has its status and is named by what was asked", async () => {
    const first = await page();
    // It works, and goes off screen, before its first save reaches core
    const answer = first.ide.responseHandlers as Record<string, unknown>;
    const { "history/save": saveIt } = answer;
    answer["history/save"] = async () => {
      throw new Error("not yet");
    };
    const id = await firstReply(first);
    await first.dispatch(switchSession({ load: session("beta") }));
    expect(entry(id)).toBeUndefined();
    answer["history/save"] = saveIt;
    await first.inChat(
      id,
      saveCurrentSession({ openNewSession: false, generateTitle: false }),
    );
    expect(entry(id)).toMatchObject({
      status: "working",
      background: { doing: "working", title: "write the tests" },
    });
    await kill(first);
    expect(await box()).toHaveTextContent("“write the tests” was working");
  });

  it("with the setting on Stop: no mark is written, and nothing is said of the chat that was on screen", async () => {
    const first = await page(undefined);
    const id = await firstReply(first);
    await first.inChat(
      id,
      saveCurrentSession({ openNewSession: false, generateTitle: false }),
    );
    expect(entry(id).status).toBe("working");
    expect(entry(id)).not.toHaveProperty("background");
    expect(
      first.requests.mock.calls.filter(
        ([type, data]) =>
          type === "history/setRunFields" && (data as any).fields.background,
      ),
    ).toEqual([]);
    await kill(first, undefined);
    await settled();
    noBox();
  });
});

it("a chat that was named, and then works on screen in another window, is not a background chat after a crash there", async () => {
  await alphaWorked();
  await box();
  expect(marked()).toEqual(["alpha"]);
  // That window: no list of its own, and the default setting
  dirs = ["file:///Users/user/other"];
  const other = await page(undefined);
  await other.dispatch(newSession(session("alpha")));
  await other.dispatch(setActive());
  await waitFor(() => expect(entry("alpha").status).toBe("working"));
  expect(marked()).toEqual([]);
});

describe("with the setting on Stop", () => {
  it("nothing is written and nothing is shown", async () => {
    const p = await page(undefined);
    await p.dispatch(newSession(session("alpha")));
    await p.dispatch(setActive());
    await p.dispatch(newSession(session("beta")));
    await settled();
    noBox();
    expect(
      p.requests.mock.calls.filter(
        ([type, data]) =>
          type === "history/setRunFields" && (data as any).fields.background,
      ),
    ).toEqual([]);
  });
});
