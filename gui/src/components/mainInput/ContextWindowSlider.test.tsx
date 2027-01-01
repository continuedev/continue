import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { renderWithProviders } from "../../util/test/render";
import { ContextWindowSlider } from "./ContextWindowSlider";

/** The messenger with the requests the slider makes answered. */
function messenger(
  opts: {
    previewError?: string;
    saveError?: string;
  } = {},
) {
  const m = new MockIdeMessenger();
  const preview = vi.fn(async (_req: unknown) => ({
    errors: [],
    changed: true,
    diff: [],
    baseHash: "h1",
    ...(opts.previewError ? { error: opts.previewError } : {}),
  }));
  const save = vi.fn(async (_req: unknown) => ({
    saved: !opts.saveError,
    errors: [],
    ...(opts.saveError ? { error: opts.saveError } : {}),
  }));
  const clear = vi.fn(async (_req: unknown) => true);
  m.responseHandlers["config/previewModelEdit"] = preview;
  m.responseHandlers["config/saveModelEdit"] = save;
  m.responseHandlers["llm/clearCapacityLimit"] = clear;
  return { m, preview, save, clear };
}

async function setup(
  props: Partial<React.ComponentProps<typeof ContextWindowSlider>> = {},
  opts: Parameters<typeof messenger>[0] = {},
) {
  const { m, preview, save, clear } = messenger(opts);
  await renderWithProviders(
    <ContextWindowSlider title="Sonnet" window={200_000} {...props} />,
    { mockIdeMessenger: m },
  );
  const slider = screen.getByRole("slider") as HTMLInputElement;
  return { slider, preview, save, clear };
}

/** Moves the slider to a notch. Apply is what saves. */
function dragTo(slider: HTMLInputElement, index: number) {
  fireEvent.change(slider, { target: { value: String(index) } });
}

function apply() {
  fireEvent.click(screen.getByTestId("context-window-apply"));
}

describe("ContextWindowSlider", () => {
  it("shows the configured window, named the way models name it", async () => {
    await setup();
    expect(screen.getByTestId("context-window-value")).toHaveTextContent(
      "200K tokens",
    );
    expect(screen.getByTestId("context-window-apply")).toBeDisabled();
  });

  it("says when the window is a stand-in", async () => {
    await setup({ window: 128_000, unknown: true });
    expect(screen.getByTestId("context-window-value")).toHaveTextContent(
      "128K tokens (assumed)",
    );
  });

  it("moves between notches, not through every number", async () => {
    const { slider } = await setup();
    const notches = Number(slider.max) + 1;
    // The base sizes plus the window in use
    expect(notches).toBeGreaterThanOrEqual(10);
    expect(notches).toBeLessThan(20);
    expect(slider.step).toBe("1");
  });

  it("saves the notch Apply is pressed on, through preview then save", async () => {
    const { slider, preview, save } = await setup();
    dragTo(slider, Number(slider.max)); // the largest notch
    expect(save).not.toHaveBeenCalled();
    apply();
    await waitFor(() => expect(save).toHaveBeenCalled());
    const ops = [{ path: ["contextLength"], value: 2_000_000 }];
    expect((preview.mock.calls[0][0] as { ops: unknown }).ops).toEqual(ops);
    expect(save.mock.calls[0][0]).toMatchObject({
      title: "Sonnet",
      ops,
      baseHash: "h1",
    });
  });

  it("saves nothing when the slider is moved and left where it was", async () => {
    const { slider, preview, save, clear } = await setup();
    fireEvent.pointerUp(slider);
    await Promise.resolve();
    expect(preview).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(screen.getByTestId("context-window-apply")).toBeDisabled();
  });

  it("clears a capacity limit when Apply keeps the configured window", async () => {
    const { preview, save, clear } = await setup({
      capacity: true,
      inUse: 180_000,
    });
    expect(screen.getByTestId("context-window-in-use").textContent).toContain(
      "180K",
    );
    const applyButton = screen.getByTestId("context-window-apply");
    expect(applyButton).not.toBeDisabled();
    fireEvent.click(applyButton);
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(clear.mock.calls[0][0]).toEqual({ title: "Sonnet" });
    expect(preview).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("saves a new window and clears the capacity limit", async () => {
    const { slider, save, clear } = await setup({ capacity: true });
    dragTo(slider, Number(slider.max));
    apply();
    await waitFor(() => expect(save).toHaveBeenCalled());
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(save.mock.calls[0][0]).toMatchObject({
      title: "Sonnet",
      ops: [{ path: ["contextLength"], value: 2_000_000 }],
    });
  });

  it("does not save a change the preview refuses, and says why", async () => {
    const { slider, save } = await setup(
      {},
      { previewError: "This config has no models list." },
    );
    dragTo(slider, 0);
    apply();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This config has no models list.",
    );
    expect(save).not.toHaveBeenCalled();
    // The slider goes back to the window that is still configured
    expect(screen.getByTestId("context-window-value")).toHaveTextContent(
      "200K tokens",
    );
  });

  it("says when the save fails, and goes back", async () => {
    const { slider } = await setup({}, { saveError: "The file changed." });
    dragTo(slider, 0);
    apply();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The file changed.",
    );
    expect(screen.getByTestId("context-window-value")).toHaveTextContent(
      "200K tokens",
    );
  });
});
