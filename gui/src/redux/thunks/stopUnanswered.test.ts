import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { stopResponseThunk } from "./paletteCommands";

/* Stop must not wait without limit for the extension to confirm it */

function storeWithRunning(name: string) {
  const state = getEmptyRootState();
  state.session.history = [
    {
      message: { id: "u", role: "user", content: "run it" },
      contextItems: [],
    },
    {
      message: { id: "a", role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "c1",
          toolCall: {
            id: "c1",
            type: "function",
            function: { name, arguments: "{}" },
          },
          parsedArgs: {},
          status: "calling",
        },
      ],
    },
  ] as any;
  return createMockStore(state);
}

describe("Stop when the extension does not answer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["run_terminal_command", "process/killTerminalProcess", true],
    ["read_file", "tools/cancel", false],
  ])("ends %s after 10 s", async (name, request, warns) => {
    const store = storeWithRunning(name);
    const answers = store.mockIdeMessenger.request.bind(store.mockIdeMessenger);
    vi.spyOn(store.mockIdeMessenger, "request").mockImplementation(((
      type: any,
      data: any,
    ) =>
      type === request ? new Promise(() => {}) : answers(type, data)) as any);
    const posted = vi.spyOn(store.mockIdeMessenger, "post");

    let done = false;
    void store.dispatch(stopResponseThunk() as any).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(10_500);

    expect(done).toBe(true);
    const history = (store.getState() as any).session.history;
    expect(history[1].toolCallStates[0].status).toBe("canceled");
    expect(
      posted.mock.calls.some(
        ([type, content]) =>
          type === "showToast" && String(content).includes("did not confirm"),
      ),
    ).toBe(warns);
  });
});
