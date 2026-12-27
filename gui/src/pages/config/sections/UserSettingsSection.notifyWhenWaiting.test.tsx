import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { setupStore } from "../../../redux/store";
import { renderWithProviders } from "../../../util/test/render";
import { answerProtectionsReads } from "./permissions/protectionsTestHost";
import { UserSettingsSection } from "./UserSettingsSection";

const TITLE = "Notify When Waiting For You";

describe("General: notify when waiting (UX62)", () => {
  it("shows the setting off by default, says so, and saves it on", async () => {
    const ideMessenger = new MockIdeMessenger();
    answerProtectionsReads(ideMessenger);
    const post = vi.spyOn(ideMessenger, "post");
    const store = setupStore({ ideMessenger });
    await renderWithProviders(<UserSettingsSection />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    let row: HTMLElement = screen.getByText(TITLE);
    while (!row.querySelector('[role="switch"]')) row = row.parentElement!;
    expect(row.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(row.textContent).toContain("Default: Off.");
    const toggle = row.querySelector<HTMLElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(post).toHaveBeenCalledWith("config/updateSharedConfig", {
      notifyWhenWaiting: true,
    });
  });
});
