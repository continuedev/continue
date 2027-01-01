import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { setCompactionLoading } from "../../redux/slices/sessionSlice";
import { setupStore } from "../../redux/store";
import { renderWithProviders } from "../../util/test/render";
import ConversationSummary from "./ConversationSummary";

const item = { message: { role: "user", content: "x" }, contextItems: [] };

function storeWith(
  progress:
    { startedAt: number; spanTokens?: number; requestId?: string } | undefined,
  ideMessenger = new MockIdeMessenger(),
) {
  const store = setupStore({ ideMessenger });
  if (progress) {
    store.dispatch(
      setCompactionLoading({ index: 0, loading: true, ...progress }),
    );
  }
  return store;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ConversationSummary while compacting", () => {
  it("shows the size and ticks once a second", async () => {
    const store = storeWith({ startedAt: Date.now(), spanTokens: 182_000 });
    const view = await renderWithProviders(
      <ConversationSummary item={item as any} index={0} />,
      { store },
    );
    const text = () => view.getByTestId("compaction-status").textContent;
    expect(text()).toBe("Summarizing 182k tokens, 0 s");
    await act(async () => {
      vi.advanceTimersByTime(35_000);
    });
    expect(text()).toBe("Summarizing 182k tokens, 35 s");
  });

  it("shows only the time when the size is not known", async () => {
    const store = storeWith({ startedAt: Date.now() - 12_000 });
    const view = await renderWithProviders(
      <ConversationSummary item={item as any} index={0} />,
      { store },
    );
    expect(view.getByTestId("compaction-status").textContent).toBe(
      "Summarizing conversation, 12 s",
    );
  });

  it("shows nothing when no compaction is running and there is no summary", async () => {
    const view = await renderWithProviders(
      <ConversationSummary item={item as any} index={0} />,
      { store: storeWith(undefined) },
    );
    expect(view.queryByTestId("compaction-status")).toBeNull();
  });

  it("Stop posts abort with the request in flight", async () => {
    const ideMessenger = new MockIdeMessenger();
    const posts: [string, unknown, string | undefined][] = [];
    const realPost = ideMessenger.post.bind(ideMessenger);
    ideMessenger.post = ((type: string, data: unknown, id?: string) => {
      posts.push([type, data, id]);
      return realPost(type as any, data as any, id);
    }) as typeof ideMessenger.post;
    const store = storeWith(
      { startedAt: Date.now(), requestId: "req-stop" },
      ideMessenger,
    );
    const view = await renderWithProviders(
      <ConversationSummary item={item as any} index={0} />,
      { store, mockIdeMessenger: ideMessenger },
    );
    await act(async () => {
      view.getByTestId("compaction-stop").click();
    });
    expect(posts).toContainEqual(["abort", undefined, "req-stop"]);
  });
});
