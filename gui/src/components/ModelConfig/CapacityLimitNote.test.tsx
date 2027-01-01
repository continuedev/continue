import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { renderWithProviders } from "../../util/test/render";
import { ContextLengthControl } from "./ContextLengthControl";

const entry = {
  provider: "openai",
  host: "127.0.0.1",
  model: "local-model",
  failedAt: 625000,
  limit: 562500,
  count: 1,
  firstSeen: "2026-12-09",
  readOn: "2026-12-09",
  expires: "2026-12-16",
};

describe("the context length with a capacity limit", () => {
  it("says what failed and what is planned for, keeps the real window as the default, and clears it", async () => {
    const ideMessenger = new MockIdeMessenger();
    const request = vi.spyOn(ideMessenger, "request");
    await renderWithProviders(
      <ContextLengthControl
        value=""
        onChange={() => {}}
        published={1048576}
        source="config"
        capacity={{ entry, title: "Local" }}
      />,
      { mockIdeMessenger: ideMessenger },
    );
    const note = screen.getByTestId("capacity-limit-note");
    expect(note.textContent).toContain(
      `at ${(625000).toLocaleString()} tokens`,
    );
    expect(note.textContent).toContain("configured window is still in use");
    expect(note.textContent).toContain(
      `plan for ${(562500).toLocaleString()} until 2026-12-16`,
    );
    expect(screen.getByText("Accept")).toBeInTheDocument();
    // The default shown is the model's own window, not the lowered one
    expect(
      (screen.getByTestId("context-length-number") as HTMLInputElement)
        .placeholder,
    ).toBe("1048576");
    await act(async () => {
      screen.getByText("Clear").click();
    });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("llm/clearCapacityLimit", {
        title: "Local",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("capacity-limit-note")).toBeNull(),
    );
  });
});
