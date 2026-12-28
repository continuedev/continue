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

const button = () => within(rowFor("Thinking Display")).getByRole("button");

describe("Thinking Display setting", () => {
  it("shows the real default when nothing is set", async () => {
    await renderWith({});
    expect(button()).toHaveTextContent("Live, then fold (default)");
  });

  it("shows the older Keep Thinking Expanded as Always expanded", async () => {
    await renderWith({ keepThinkingExpanded: true });
    expect(button()).toHaveTextContent("Always expanded");
  });

  it("saves the choice, and the older boolean beside it", async () => {
    const { store, ideMessenger } = await renderWith({});
    const post = vi.spyOn(ideMessenger, "post");
    fireEvent.click(button());
    fireEvent.click(
      await screen.findByRole("option", { name: "Always folded" }),
    );
    expect(post).toHaveBeenCalledWith("config/updateSharedConfig", {
      thinkingDisplay: "collapsed",
      keepThinkingExpanded: false,
    });
    expect(store.getState().config.config.ui?.thinkingDisplay).toBe(
      "collapsed",
    );
    expect(button()).toHaveTextContent("Always folded");
  });
});
