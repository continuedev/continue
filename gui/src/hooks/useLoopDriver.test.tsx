import { act, render } from "@testing-library/react";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdeMessengerProvider } from "../context/IdeMessenger";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import { setLoop } from "../redux/slices/sessionSlice";
import { setupStore } from "../redux/store";
import { useLoopDriver } from "./useLoopDriver";

/** Each step the driver took, ended by the test */
const steps = vi.hoisted(() => [] as (() => void)[]);

vi.mock("../redux/thunks/loop", async (original) => ({
  ...(await original<typeof import("../redux/thunks/loop")>()),
  advanceLoop: () => () =>
    new Promise<void>((resolve) => {
      steps.push(resolve);
    }),
  syncLoopPolicy: () => () => Promise.resolve(),
}));

function Driver({ sessionId }: { sessionId: string }) {
  useLoopDriver(sessionId);
  return null;
}

describe("a loop step that outlives the page that started it", () => {
  beforeEach(() => {
    steps.length = 0;
  });

  it("is not joined by a second one, and the next page's driver goes on after it", async () => {
    const ideMessenger = new MockIdeMessenger();
    const store = setupStore({ ideMessenger });
    const sessionId = store.getState().session.id;
    store.dispatch(
      setLoop({
        status: "running",
        round: 1,
        startedAt: new Date().toISOString(),
        budget: {},
        items: [],
        questions: [],
        answers: [],
        grants: [],
        tokensAtStart: 0,
      } as any),
    );
    const mount = () =>
      render(
        <IdeMessengerProvider messenger={ideMessenger}>
          <Provider store={store}>
            <Driver sessionId={sessionId} />
          </Provider>
        </IdeMessengerProvider>,
      );
    // Such as an item's check: the loop runs, and no reply streams
    const page = mount();
    expect(steps).toHaveLength(1);
    page.unmount();
    mount();
    await act(async () => {});
    expect(steps).toHaveLength(1);
    await act(async () => steps[0]());
    expect(steps).toHaveLength(2);
  });
});
