import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import type { AppThunkDispatch, RootState } from "../store";
import { resumeTurn } from "./resumeTurn";

describe("resumeTurn", () => {
  it("does not send while core is still busy with this session", async () => {
    const messenger = new MockIdeMessenger();
    messenger.responseHandlers["llm/sessionBusy"] = (async () => true) as any;
    const state = getEmptyRootState();
    state.session.id = "s1";
    state.session.history = [
      {
        message: { id: "u0", role: "user", content: "Fix it" },
        contextItems: [],
        editorState: { type: "doc" },
      },
      {
        message: { id: "a0", role: "assistant", content: "Working" },
        contextItems: [],
        interrupted: "reloaded",
      },
    ] as any;
    const store = createMockStore(state, messenger);
    const posts: unknown[] = [];
    messenger.post = ((type: string, data: unknown) => {
      posts.push([type, data]);
    }) as typeof messenger.post;
    await (store.dispatch as AppThunkDispatch)(resumeTurn());
    expect((store.getState() as RootState).session.isStreaming).toBe(false);
    expect((store.getState() as RootState).session.history).toHaveLength(2);
    expect(posts).toContainEqual([
      "showToast",
      [
        "warning",
        "This chat is still finishing a request from before the reload. Resume when that request has stopped.",
      ],
    ]);
  });
});
