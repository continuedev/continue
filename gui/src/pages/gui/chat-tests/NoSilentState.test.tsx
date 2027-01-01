import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateConfig } from "../../../redux/slices/configSlice";
import { newSession } from "../../../redux/slices/sessionSlice";
import { callToolById } from "../../../redux/thunks/callToolById";
import { addAndSelectMockLlm } from "../../../util/test/config";
import { renderWithProviders } from "../../../util/test/render";
import {
  getMainEditor,
  sendInputWithMockedResponse,
} from "../../../util/test/utils";
import { Chat } from "../Chat";

/*
 * No state of a turn is silent: preparing the request, waiting out an
 * overloaded server, and a request to the extension that is not answered.
 */

/** A reply the test sends when it chooses to, or never */
function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function chat() {
  const rendered = await renderWithProviders(<Chat />);
  await act(async () => {
    addAndSelectMockLlm(rendered.store, rendered.ideMessenger);
  });
  rendered.ideMessenger.responses["context/getSymbolsForFiles"] = {};
  return rendered;
}

const streamRequests = (messenger: { llmStreamChat: any }) =>
  vi.spyOn(messenger, "llmStreamChat");

const stopButton = () => screen.getByRole("button", { name: "Stop" });

const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element, { detail: 1 });
  });

const pause = (ms: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, ms)));

/** Moves the clock the notices read, without waiting for it */
function clockAhead() {
  const real = Date.now.bind(Date);
  let ahead = 0;
  vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
  return (ms: number) => (ahead += ms);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Preparing the request", () => {
  it("is named, and Stop ends the turn before the message was added", async () => {
    const { store, ideMessenger } = await chat();
    const environment = held<never>();
    ideMessenger.responseHandlers["environment/session"] = () =>
      environment.promise;
    const requests = streamRequests(ideMessenger);

    await sendInputWithMockedResponse(ideMessenger, "explain", []);

    await screen.findByText(/Preparing the request/);
    await click(stopButton());
    expect(screen.queryByText(/Preparing the request/)).toBeNull();
    // What was typed is back in the input
    await waitFor(async () =>
      expect((await getMainEditor()).getText()).toBe("explain"),
    );
    await act(async () => environment.resolve(undefined as never));
    await pause(50);
    expect(requests).not.toHaveBeenCalled();
    expect(store.getState().session.history).toEqual([]);
  });

  it("Stop while context is read sends nothing, even when it arrives later", async () => {
    const { store, ideMessenger } = await chat();
    const config = store.getState().config.config;
    await act(async () => {
      store.dispatch(
        updateConfig({
          ...config,
          experimental: {
            ...config.experimental,
            defaultContext: [{ name: "diff", params: {} }],
          },
        }),
      );
    });
    const items = held<never[]>();
    ideMessenger.responseHandlers["context/getContextItems"] = () =>
      items.promise;
    const requests = streamRequests(ideMessenger);

    await sendInputWithMockedResponse(ideMessenger, "explain", []);

    await screen.findByText(/Preparing the request/);
    await click(stopButton());
    await act(async () => items.resolve([]));
    await pause(50);
    expect(requests).not.toHaveBeenCalled();
    expect(store.getState().session.history).toEqual([]);
    expect(store.getState().session.isStreaming).toBe(false);
  });
});

describe("An overloaded server", () => {
  function overloadedOnce(
    messenger: Awaited<ReturnType<typeof chat>>["ideMessenger"],
  ) {
    const original = messenger.llmStreamChat.bind(messenger);
    let failed = false;
    return vi
      .spyOn(messenger, "llmStreamChat")
      .mockImplementation(async function* (msg, signal) {
        if (!failed) {
          failed = true;
          throw new Error("529 overloaded_error");
        }
        return yield* original(msg, signal);
      });
  }

  async function waiting() {
    const rendered = await chat();
    const requests = overloadedOnce(rendered.ideMessenger);
    await sendInputWithMockedResponse(rendered.ideMessenger, "explain", [
      { role: "assistant", content: "Here it is" },
    ]);
    await screen.findByText(/Server overloaded: retrying in \d s/);
    return { ...rendered, requests };
  }

  it("counts down with the message still shown, and Stop ends the wait", async () => {
    const { store, requests } = await waiting();
    expect(store.getState().session.history[0]?.message.role).toBe("user");

    await click(stopButton());
    expect(screen.queryByText(/Server overloaded/)).toBeNull();
    await waitFor(async () =>
      expect((await getMainEditor()).getText()).toBe("explain"),
    );
    await pause(2300);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it("Retry now sends at once, once", async () => {
    const { store, requests } = await waiting();

    await click(screen.getByRole("button", { name: "Retry now" }));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(2), {
      timeout: 1000,
    });
    await screen.findByText("Here it is");
    expect(
      store.getState().session.history.filter((i) => i.message.role === "user"),
    ).toHaveLength(1);
    expect((await getMainEditor()).getText()).toBe("");
  });

  it("queues a message typed during the wait", async () => {
    const { store, ideMessenger } = await waiting();

    await sendInputWithMockedResponse(ideMessenger, "and then", [
      { role: "assistant", content: "Here it is" },
    ]);

    expect(store.getState().session.queuedMessages).toHaveLength(1);
    await click(stopButton());
  });
});

describe("A request the extension does not answer", () => {
  it("llm/compileChat: says what is waiting after 60 s, Keep waiting or Stop", async () => {
    const { store, ideMessenger } = await chat();
    const compiled = held<never>();
    ideMessenger.responseHandlers["llm/compileChat"] = () => compiled.promise;
    const requests = streamRequests(ideMessenger);
    const advance = clockAhead();

    await sendInputWithMockedResponse(ideMessenger, "explain", []);
    await screen.findByText(/Preparing the request/);
    expect(screen.queryByTestId("overdue-wait")).toBeNull();

    advance(61_000);
    const notice = await screen.findByTestId("overdue-wait");
    expect(notice.textContent).toContain(
      "The extension has not finished preparing the request after 60 s",
    );
    await click(screen.getByRole("button", { name: "Keep waiting" }));
    expect(screen.queryByTestId("overdue-wait")).toBeNull();
    expect(store.getState().session.isStreaming).toBe(true);

    advance(61_000);
    await screen.findByTestId("overdue-wait");
    await click(screen.getByTestId("overdue-wait-stop"));
    expect(screen.queryByTestId("overdue-wait")).toBeNull();
    expect(store.getState().session.isStreaming).toBe(false);
    expect(requests).not.toHaveBeenCalled();
  });

  it("tools/call: says which action is waiting, and does not end it", async () => {
    const { store, ideMessenger } = await chat();
    ideMessenger.responseHandlers["tools/call"] = () => held<never>().promise;
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "s1",
          title: "t",
          workspaceDirectory: "",
          history: [
            {
              message: { role: "user", content: "run it" },
              contextItems: [],
            },
            {
              message: { role: "assistant", content: "" },
              contextItems: [],
              toolCallStates: [
                {
                  toolCallId: "c1",
                  toolCall: {
                    id: "c1",
                    type: "function",
                    function: {
                      name: "run_terminal_command",
                      arguments: '{"command":"npm test"}',
                    },
                  },
                  parsedArgs: { command: "npm test" },
                  status: "generated",
                },
              ],
            },
          ],
        }),
      );
    });
    const cancels = vi.spyOn(ideMessenger, "request");
    const advance = clockAhead();
    await act(async () => {
      void store.dispatch(callToolById({ toolCallId: "c1" }));
    });
    expect(screen.queryByTestId("overdue-wait")).toBeNull();

    advance(10 * 60_000 + 1000);
    const notice = await screen.findByTestId("overdue-wait");
    expect(notice.textContent).toContain("npm test");
    expect(notice.textContent).toContain("has not returned after 10 min");
    await pause(600);
    expect(store.getState().session.history[1].toolCallStates![0].status).toBe(
      "calling",
    );
    expect(
      cancels.mock.calls.filter(([type]) => /cancel|kill/i.test(String(type))),
    ).toEqual([]);
  });
});
