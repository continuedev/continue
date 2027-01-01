import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../../../context/MockIdeMessenger";
import { clearKeptOpenState } from "../../../../hooks/useKeptOpenState";
import {
  EMPTY_CONFIG,
  updateConfig,
} from "../../../../redux/slices/configSlice";
import { newSession } from "../../../../redux/slices/sessionSlice";
import { setupStore } from "../../../../redux/store";
import { renderWithProviders } from "../../../../util/test/render";
import { PendingToolCallToolbar } from "./PendingToolCallToolbar";

const SECRET = "sk-abcdefghijklmnopqrstuvwx";

const call = (id: string, args: Record<string, unknown>) =>
  ({
    toolCallId: id,
    toolCall: {
      id,
      type: "function",
      function: { name: "mcp_db_query", arguments: JSON.stringify(args) },
    },
    parsedArgs: args,
    status: "generated",
  }) as any;

async function setup(calls: any[]) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<PendingToolCallToolbar />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {
    store.dispatch(updateConfig({ ...EMPTY_CONFIG }));
    store.dispatch(
      newSession({
        sessionId: "s",
        title: "t",
        workspaceDirectory: "",
        history: [
          {
            message: { role: "assistant", content: "" },
            contextItems: [],
            toolCallStates: calls,
          },
        ],
      } as any),
    );
  });
}

describe("PendingToolCallToolbar: the Arguments view", () => {
  afterEach(() => {
    clearKeptOpenState();
    document.body.innerHTML = "";
  });

  it("offers each waiting call's arguments beside its buttons, closed until opened", async () => {
    await setup([
      call("a", { sql: "select 1", limit: 5 }),
      call("b", { sql: "select 2" }),
    ]);
    const toolbar = screen.getByTestId("pending-tool-call-toolbar");
    const toggles = within(toolbar).getAllByTestId(
      "tool-call-arguments-toggle",
    );
    expect(toggles).toHaveLength(2);
    expect(toggles[0].getAttribute("aria-expanded")).toBe("false");
    // Focus still goes to Accept, not to the disclosure
    expect(document.activeElement).toBe(
      screen.getByTestId("accept-tool-call-button-a"),
    );

    fireEvent.click(toggles[0]);
    expect(toggles[0].getAttribute("aria-expanded")).toBe("true");
    const panels = within(toolbar).getAllByTestId("tool-call-arguments");
    expect(panels).toHaveLength(1);
    expect(
      within(panels[0]).getByTestId("tool-call-argument-sql").textContent,
    ).toContain("select 1");
    expect(
      within(panels[0]).getByTestId("tool-call-argument-limit").textContent,
    ).toContain("5");
    expect(within(panels[0]).getByRole("switch", { name: "Raw" })).toBeTruthy();
  });

  it("hides a credential there too", async () => {
    await setup([call("a", { header: `Authorization: Bearer ${SECRET}` })]);
    fireEvent.click(screen.getByTestId("tool-call-arguments-toggle"));
    const panel = screen.getByTestId("tool-call-arguments");
    expect(panel.textContent).toContain("Authorization");
    expect(panel.textContent).not.toContain(SECRET);
    fireEvent.click(within(panel).getByRole("switch", { name: "Raw" }));
    expect(panel.textContent).not.toContain(SECRET);
  });
});
