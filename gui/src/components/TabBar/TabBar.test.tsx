import { act, fireEvent, screen, within } from "@testing-library/react";
import { NEW_SESSION_TITLE } from "core/util/constants";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  newSession,
  updateSessionTitle,
} from "../../redux/slices/sessionSlice";
import { setTabs } from "../../redux/slices/tabsSlice";
import { renderWithProviders } from "../../util/test/render";
import { TabBar } from "./TabBar";

let archived: { id: string; archived: boolean; at?: number }[] = [];
/** What the tab bar asked core, in order */
let asked: { type: string; data: any }[] = [];

async function renderTabs() {
  const messenger = new MockIdeMessenger();
  messenger.responseHandlers["history/rename"] = async ({ id, title }) => ({
    sessionId: id,
    title,
    dateCreated: "0",
    workspaceDirectory: "",
  });
  // What the tab bar asked core to archive
  archived = [];
  messenger.responseHandlers["history/archive"] = async (data) => {
    archived.push(data);
    return {
      sessionId: data.id,
      title: "",
      dateCreated: "0",
      workspaceDirectory: "",
      archived: 1,
    };
  };
  asked = [];
  const request = messenger.request.bind(messenger);
  messenger.request = (async (type: any, data: any) => {
    asked.push({ type, data });
    return request(type, data);
  }) as typeof messenger.request;
  const rendered = await renderWithProviders(<TabBar />, {
    mockIdeMessenger: messenger,
  });
  const current = rendered.store.getState().session.id;
  act(() => {
    rendered.store.dispatch(
      setTabs([
        { id: "t1", title: "Now", isActive: true, sessionId: current },
        { id: "t2", title: "Earlier", isActive: false, sessionId: "s-old" },
      ]),
    );
  });
  return rendered;
}

describe("TabBar session actions", () => {
  it("archives a tab's session and closes the tab", async () => {
    const { store } = await renderTabs();
    const tab = screen.getByText("Earlier").parentElement!;
    fireEvent.click(
      within(tab).getByRole("button", { name: "Archive Earlier" }),
    );
    await act(async () => {});
    expect(archived).toEqual([{ id: "s-old", archived: true }]);
    expect(store.getState().tabs.tabs.map((t) => t.id)).toEqual(["t1"]);
  });

  it("does not archive an open session that has nothing in it", async () => {
    const { store } = await renderTabs();
    const tab = screen.getByText("Now").parentElement!;
    fireEvent.click(within(tab).getByRole("button", { name: "Archive Now" }));
    await act(async () => {});
    expect(archived).toEqual([]);
  });

  it("renames a tab's session on double-click", async () => {
    const { store } = await renderTabs();
    fireEvent.doubleClick(screen.getByText("Earlier"));
    const input = screen.getByTestId("tab-rename-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  Plan  B " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(screen.queryByTestId("tab-rename-input")).toBeNull();
    expect(store.getState().tabs.tabs.find((t) => t.id === "t2")?.title).toBe(
      "Plan B",
    );
  });

  it("does not rename on Escape or to an empty title", async () => {
    const { store } = await renderTabs();
    fireEvent.doubleClick(screen.getByText("Earlier"));
    fireEvent.keyDown(screen.getByTestId("tab-rename-input"), {
      key: "Escape",
    });
    await act(async () => {});
    fireEvent.doubleClick(screen.getByText("Earlier"));
    const input = screen.getByTestId("tab-rename-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(store.getState().tabs.tabs.find((t) => t.id === "t2")?.title).toBe(
      "Earlier",
    );
  });

  it("does not save the first message as the title when the generated one arrives while the box is open", async () => {
    const { store } = await renderTabs();
    const sessionId = store.getState().session.id;
    act(() => {
      store.dispatch(
        newSession({
          sessionId,
          title: NEW_SESSION_TITLE,
          workspaceDirectory: "",
          history: [
            {
              message: { role: "user", content: "Fix the login page" },
              contextItems: [],
            },
          ],
        }),
      );
    });
    fireEvent.doubleClick(screen.getByText("Fix the login page"));
    act(() => {
      store.dispatch(updateSessionTitle("Login repair"));
    });
    fireEvent.blur(screen.getByTestId("tab-rename-input"));
    await act(async () => {});
    expect(asked.filter((a) => a.type === "history/rename")).toEqual([]);
    expect(store.getState().session.title).toBe("Login repair");
    expect(screen.getByText("Login repair")).toBeInTheDocument();
  });

  it("opens a new session in a new tab", async () => {
    const { store } = await renderTabs();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await act(async () => {});
    const tabs = store.getState().tabs.tabs;
    expect(tabs).toHaveLength(3);
    expect(tabs.at(-1)!.isActive).toBe(true);
  });

  it("the New session button closes the session it leaves in core", async () => {
    const { store } = await renderTabs();
    const leaving = store.getState().session.id;
    act(() => {
      store.dispatch(
        newSession({
          sessionId: leaving,
          title: "Now",
          workspaceDirectory: "",
          history: [
            {
              message: { id: "m1", role: "user", content: "hi" },
              contextItems: [],
            },
          ],
        } as any),
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await act(async () => {});
    await act(async () => {});
    expect(store.getState().session.id).not.toBe(leaving);
    expect(asked).toContainEqual({
      type: "history/close",
      data: { id: leaving },
    });
  });

  describe("when core refuses to archive", () => {
    it("keeps the tab and says why and what to do", async () => {
      const messenger = new MockIdeMessenger();
      messenger.responseHandlers["history/archive"] = async () => {
        throw new Error("Session s-old is not in the list");
      };
      const rendered = await renderWithProviders(<TabBar />, {
        mockIdeMessenger: messenger,
      });
      act(() => {
        rendered.store.dispatch(
          setTabs([
            {
              id: "t1",
              title: "Now",
              isActive: true,
              sessionId: rendered.store.getState().session.id,
            },
            { id: "t2", title: "Earlier", isActive: false, sessionId: "s-old" },
          ]),
        );
      });
      const tab = screen.getByText("Earlier").parentElement!;
      fireEvent.click(
        within(tab).getByRole("button", { name: "Archive Earlier" }),
      );
      await act(async () => {});
      await act(async () => {});
      expect(rendered.store.getState().tabs.tabs.map((t) => t.id)).toEqual([
        "t1",
        "t2",
      ]);
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("Earlier");
      expect(alert.textContent).toContain("could not be archived");
      expect(alert.textContent).toContain("is not in the list");
      expect(alert.textContent).toMatch(/tab is still open/i);
    });
  });
});
