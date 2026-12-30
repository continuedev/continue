import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { setConfigResult } from "../../../redux/slices/configSlice";
import { setupStore } from "../../../redux/store";
import { renderWithProviders } from "../../../util/test/render";
import { UserSettingsSection } from "./UserSettingsSection";

/** The settings row that holds `title`. */
function rowFor(title: string): HTMLElement {
  let row: HTMLElement | null = screen.getByText(title);
  while (row && !row.querySelector("button")) row = row.parentElement;
  return row!;
}

async function renderWith(ui: object) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<UserSettingsSection />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  // After mount, so a config load started by the providers does not replace it
  await act(async () => {
    store.dispatch(
      setConfigResult({
        config: { ...store.getState().config.config, ui },
        errors: undefined,
        configLoadInterrupted: false,
      }),
    );
  });
  return { store, ideMessenger };
}

const button = () =>
  within(rowFor("When You Switch Chats")).getByRole("button");

describe("When You Switch Chats setting", () => {
  it("shows the real default when nothing is set", async () => {
    await renderWith({});
    expect(button()).toHaveTextContent("Stop (default)");
  });

  it("says what each choice does, and at Keep that files can be shared", async () => {
    await renderWith({});
    const row = rowFor("When You Switch Chats");
    for (const label of ["Keep running", "Pause", "Stop", "Ask each time"]) {
      expect(row).toHaveTextContent(label);
    }
    expect(row).toHaveTextContent("can edit the same files");
  });

  it("saves the choice", async () => {
    const { store, ideMessenger } = await renderWith({});
    const post = vi.spyOn(ideMessenger, "post");
    fireEvent.click(button());
    fireEvent.click(
      await screen.findByRole("option", { name: "Keep running" }),
    );
    expect(post).toHaveBeenCalledWith("config/updateSharedConfig", {
      sessionsOnSwitch: "keep",
    });
    expect(store.getState().config.config.ui?.sessionsOnSwitch).toBe("keep");
    expect(button()).toHaveTextContent("Keep running");
  });
});
