import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import {
  newSession,
  noteStreamEnded,
  noteStreamSent,
  setActive,
  setInactive,
  setToolCallCalling,
  streamUpdate,
  updateHistoryItemAtIndex,
} from "../../../redux/slices/sessionSlice";
import { setupStore } from "../../../redux/store";
import * as currentActions from "../../../util/currentActions";
import { renderWithProviders } from "../../../util/test/render";
import { CurrentActions } from "./CurrentActions";

const SECRET = "sk-abcdefghijklmnopqrstuvwx";

const written = (id: string, name: string, args: object, extra: object = {}) =>
  ({
    toolCallId: id,
    status: "generated",
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
    parsedArgs: args,
    ...extra,
  }) as any;

describe("the actions line above the input", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const row = () => screen.getByTestId("current-actions");
  const tick = async (ms: number) => {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  };

  /** A turn with the person's message and an empty reply, request sent */
  async function streaming() {
    const ideMessenger = new MockIdeMessenger();
    const store = setupStore({ ideMessenger });
    await renderWithProviders(<CurrentActions />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    expect(screen.queryByTestId("current-actions")).toBeNull();
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "s",
          title: "t",
          workspaceDirectory: "",
          history: [
            { message: { role: "user", content: "hi" }, contextItems: [] },
            { message: { role: "assistant", content: "" }, contextItems: [] },
          ],
        } as any),
      );
      store.dispatch(setActive());
      store.dispatch(
        noteStreamSent({ sentAt: Date.now(), silenceLimitMs: 120_000 }),
      );
    });
    return store;
  }

  const setCalls = (store: any, calls: any[]) =>
    act(async () => {
      store.dispatch(
        updateHistoryItemAtIndex({
          index: 1,
          updates: { toolCallStates: calls },
        } as any),
      );
    });

  const toolDelta = (args: string, withName = false) => ({
    role: "assistant" as const,
    content: "",
    toolCalls: [
      {
        ...(withName && { id: "c1" }),
        type: "function" as const,
        function: {
          ...(withName && { name: "create_new_file" }),
          arguments: args,
        },
      },
    ],
  });

  it("keeps its row for the whole turn, with or without an action, and leaves when the turn ends", async () => {
    const store = await streaming();
    // No action yet: the row is there, at its fixed height, and empty
    expect(row().className).toContain("h-6");
    expect(row().className).toContain("overflow-hidden");
    expect(within(row()).queryAllByRole("button")).toHaveLength(0);

    await act(async () => {
      store.dispatch(streamUpdate([toolDelta('{"filepath": "a.ts", ', true)]));
    });
    expect(row().className).toContain("h-6");
    expect(within(row()).getAllByRole("button")).toHaveLength(1);

    await act(async () => {
      store.dispatch(setInactive());
    });
    expect(screen.queryByTestId("current-actions")).toBeNull();
  });

  it("follows a call from its first delta to its end: kind, object, size, check, run, done", async () => {
    const store = await streaming();
    await act(async () => {
      store.dispatch(streamUpdate([toolDelta("", true)]));
    });
    const entry = () => screen.getByTestId("current-action-c1");
    expect(entry().textContent).toBe("New file · writing a file");
    expect(entry().dataset.kind).toBe("create");
    expect(entry().dataset.state).toBe("arriving");
    // The glyph is decoration: the words say the kind
    expect(entry().querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );

    await act(async () => {
      store.dispatch(
        streamUpdate([toolDelta('{"filepath": "src/foo.ts", "contents": "a')]),
      );
      store.dispatch(streamUpdate([toolDelta("\\nb\\nc")]));
    });
    await tick(500);
    expect(entry().textContent).toBe("New file · src/foo.ts · 3 lines so far");
    expect(entry().getAttribute("title")).toBe(
      "New file · src/foo.ts · 3 lines so far. Press to see the arguments",
    );

    await setCalls(store, [
      written("c1", "create_new_file", {
        filepath: "src/foo.ts",
        contents: "x",
      }),
    ]);
    await act(async () => {
      store.dispatch(noteStreamEnded());
    });
    expect(entry().textContent).toBe("New file · src/foo.ts · being checked");

    await act(async () => {
      store.dispatch(setToolCallCalling({ toolCallId: "c1" }));
    });
    expect(entry().textContent).toBe("New file · src/foo.ts · running");
    await tick(12_000);
    expect(entry().textContent).toBe("New file · src/foo.ts · running 12 s");

    await setCalls(store, [
      written(
        "c1",
        "create_new_file",
        { filepath: "src/foo.ts", contents: "x" },
        { status: "done", endedAt: Date.now() },
      ),
    ]);
    expect(entry().textContent).toBe("New file · src/foo.ts · done");
    expect(entry().dataset.state).toBe("done");
    // It leaves the line by itself; the row stays
    await tick(3_000);
    expect(screen.queryByTestId("current-action-c1")).toBeNull();
    expect(row()).toBeTruthy();
  });

  it("says a call waits for the person once the request is over", async () => {
    const store = await streaming();
    await setCalls(store, [
      written("t", "run_terminal_command", { command: "npm test" }),
    ]);
    await act(async () => {
      store.dispatch(noteStreamEnded());
      store.dispatch(setInactive());
    });
    expect(screen.getByTestId("current-action-t").textContent).toBe(
      "Terminal · npm test · waiting for you",
    );
  });

  it("shows two parallel actions and counts the rest, on one line", async () => {
    const store = await streaming();
    await setCalls(store, [
      written("a", "read_file", { filepath: "a.ts" }),
      written("b", "grep_search", { query: "x" }),
      written("c", "ls", { dirPath: "src" }),
      written("d", "fetch_url_content", { url: "https://example.com/x" }),
    ]);
    // Two entries and the button that lists the rest
    expect(within(row()).getAllByRole("button")).toHaveLength(3);
    const more = screen.getByTestId("current-actions-more");
    expect(more.textContent).toBe("+2");
    expect(more.getAttribute("title")).toBe(
      "List · src · being checked\nWeb · example.com · being checked",
    );
    // An entry cuts its text instead of widening the row
    expect(
      screen.getByTestId("current-action-a").querySelector("span")?.className,
    ).toContain("truncate");
  });

  it("opens the actions it counted in a list, each opening its arguments", async () => {
    const store = await streaming();
    await setCalls(store, [
      written("a", "read_file", { filepath: "a.ts" }),
      written("b", "grep_search", { query: "x" }),
      written("c", "ls", { dirPath: "src" }),
      written("d", "fetch_url_content", { url: "https://example.com/x" }),
    ]);
    const more = screen.getByRole("button", { name: "2 more actions" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("current-actions-rest")).toBeNull();
    // The row keeps its height: the list opens above it
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByTestId("current-actions-rest");
    expect(more.getAttribute("aria-controls")).toBe(list.id);
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    expect(row().className).toContain("h-6");

    fireEvent.keyDown(list, { key: "Escape" });
    expect(screen.queryByTestId("current-actions-rest")).toBeNull();

    fireEvent.click(more);
    fireEvent.click(
      within(screen.getByTestId("current-actions-rest")).getByTestId(
        "current-action-d",
      ),
    );
    expect(screen.queryByTestId("current-actions-rest")).toBeNull();
    expect(
      within(screen.getByTestId("tool-call-arguments")).getByTestId(
        "tool-call-argument-url",
      ).textContent,
    ).toContain("example.com");
  });

  it("opens an action's arguments in place from the keyboard or a click, and closes them", async () => {
    const store = await streaming();
    await setCalls(store, [
      written("t", "run_terminal_command", {
        command: `API_TOKEN=${SECRET} npm test`,
      }),
    ]);
    const entry = screen.getByTestId("current-action-t");
    expect(entry.tagName).toBe("BUTTON");
    expect(entry.getAttribute("aria-expanded")).toBe("false");
    expect(entry.textContent).not.toContain(SECRET);
    entry.focus();
    expect(document.activeElement).toBe(entry);

    fireEvent.click(entry);
    expect(entry.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByTestId("tool-call-arguments");
    expect(entry.getAttribute("aria-controls")).toBe(panel.id);
    expect(
      within(panel).getByTestId("tool-call-argument-command").textContent,
    ).toContain("npm test");
    expect(panel.textContent).not.toContain(SECRET);
    // The row keeps its height: the arguments open above it
    expect(row().className).toContain("h-6");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("tool-call-arguments")).toBeNull();
    expect(entry.getAttribute("aria-expanded")).toBe("false");
  });

  it("is not a live region", async () => {
    await streaming();
    expect(row().closest("[aria-live]")).toBeNull();
    expect(row().getAttribute("role")).toBe("group");
    expect(row().getAttribute("aria-label")).toBe("Current actions");
  });

  it("reads the actions on the tick, not on every delta, also with the arguments open", async () => {
    const store = await streaming();
    await act(async () => {
      store.dispatch(
        streamUpdate([toolDelta('{"filepath": "a.ts", "contents": "a', true)]),
      );
    });
    fireEvent.click(screen.getByTestId("current-action-c1"));
    expect(screen.getByTestId("tool-call-arguments")).toBeTruthy();
    const read = vi.spyOn(currentActions, "selectCurrentActions");
    await act(async () => {
      for (let i = 0; i < 20; i++) {
        store.dispatch(streamUpdate([toolDelta("\\nline")]));
      }
    });
    expect(read.mock.calls.length).toBe(0);
    await tick(500);
    expect(read.mock.calls.length).toBe(1);
    expect(screen.getByTestId("current-action-c1").textContent).toBe(
      "New file · a.ts · 21 lines so far",
    );
  });
});
