import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { setupStore } from "../../../redux/store";
import { renderWithProviders } from "../../../util/test/render";
import { WebSpotlightControl } from "./WebSpotlightControl";

async function setup(initial: { enabled: boolean; source: string }) {
  let status = initial;
  const set = vi.fn(async ({ enabled }: { enabled: boolean }) => {
    status = { enabled, source: enabled ? "default" : "user-config" };
    return { saved: true };
  });
  const ideMessenger = new MockIdeMessenger();
  const handlers = ideMessenger.responseHandlers as any;
  handlers["config/getWebSpotlight"] = async () => status;
  handlers["config/setWebSpotlight"] = set;
  const onSummary = vi.fn();
  await renderWithProviders(<WebSpotlightControl onSummary={onSummary} />, {
    store: setupStore({ ideMessenger }),
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {});
  return { set, onSummary };
}

describe("WebSpotlightControl", () => {
  it("shows the default as on, and saves it off", async () => {
    const { set, onSummary } = await setup({
      enabled: true,
      source: "default",
    });
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(onSummary).toHaveBeenLastCalledWith(
      "Default: on, web pages and search results are marked as untrusted.",
      false,
    );

    await act(async () => void fireEvent.click(box));
    expect(set).toHaveBeenCalledWith({ enabled: false });
    expect(box.checked).toBe(false);
    expect(onSummary).toHaveBeenLastCalledWith(
      "Set by you in config.yaml: off, web pages and search results reach the model unmarked.",
      true,
    );
  });

  it("shows why a save failed, and leaves the box as it was", async () => {
    const { set } = await setup({ enabled: true, source: "default" });
    set.mockResolvedValueOnce({
      saved: false,
      error: "Not editing config.yaml: bad indentation. Correct the file.",
    } as any);
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    await act(async () => void fireEvent.click(box));
    expect(screen.getByTestId("web-spotlight").textContent).toContain(
      "Not saved. Not editing config.yaml: bad indentation. Correct the file.",
    );
    expect(box.checked).toBe(true);
  });

  it("cannot be changed here when another configuration turned it on", async () => {
    await setup({ enabled: true, source: "assistant-config" });
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
      true,
    );
  });
});
