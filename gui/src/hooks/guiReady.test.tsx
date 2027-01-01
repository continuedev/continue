import { act, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import Layout from "../components/Layout";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import Chat from "../pages/gui";
import { renderWithProviders } from "../util/test/render";

const app = (
  <Routes>
    <Route path="/" element={<Layout />}>
      <Route index element={<Chat />} />
    </Route>
  </Routes>
);

const readyPosts = (post: ReturnType<typeof vi.spyOn>) =>
  post.mock.calls.filter((call: unknown[]) => call[0] === "gui/ready").length;

afterEach(() => {
  vi.useRealTimers();
});

describe("gui/ready", () => {
  it("is said once, when a message sent in answer to it is heard", async () => {
    const messenger = new MockIdeMessenger();
    messenger.responses["edit/addCurrentSelection"] = undefined;
    const request = vi.spyOn(messenger, "request");
    const original = messenger.post.bind(messenger);
    const post = vi
      .spyOn(messenger, "post")
      .mockImplementation((type, data, id) => {
        original(type, data, id);
        // The host sends what it held as soon as it reads this
        if (type === "gui/ready") {
          messenger.mockMessageToWebview("focusEdit", undefined);
        }
      });

    await renderWithProviders(app, { mockIdeMessenger: messenger });

    await waitFor(() =>
      expect(request.mock.calls.map((call) => call[0])).toContain(
        "edit/addCurrentSelection",
      ),
    );
    expect(readyPosts(post)).toBe(1);
  });

  it("waits for the first load of the config", async () => {
    const messenger = new MockIdeMessenger();
    let loaded = () => {};
    const config = messenger.responses["config/getSerializedProfileInfo"]!;
    messenger.responseHandlers["config/getSerializedProfileInfo"] = () =>
      new Promise((resolve) => (loaded = () => resolve(config)));
    const post = vi.spyOn(messenger, "post");

    await renderWithProviders(app, { mockIdeMessenger: messenger });
    expect(readyPosts(post)).toBe(0);

    await act(async () => loaded());
    await waitFor(() => expect(readyPosts(post)).toBe(1));
  });

  it("is said after ten seconds when the config never answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const messenger = new MockIdeMessenger();
    messenger.responseHandlers["config/getSerializedProfileInfo"] = () =>
      new Promise(() => {});
    const post = vi.spyOn(messenger, "post");

    await renderWithProviders(app, { mockIdeMessenger: messenger });
    expect(readyPosts(post)).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(readyPosts(post)).toBe(1);
  });
});
