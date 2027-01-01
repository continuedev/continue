import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdeMessengerProvider } from "../context/IdeMessenger";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import { setupStore } from "../redux/store";
import ErrorPage from "./error";

const STACK_MARK = "at Broken (secret-file.tsx:12:3)";

function Broken(): never {
  const e = new Error("Cannot read properties of undefined");
  e.stack = `Error: Cannot read properties of undefined\n    ${STACK_MARK}`;
  throw e;
}

function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  const router = createMemoryRouter(
    [
      { path: "/", element: <div data-testid="home">home</div> },
      { path: "/broken", element: <Broken />, errorElement: <ErrorPage /> },
    ],
    { initialEntries: ["/broken"] },
  );
  render(
    <IdeMessengerProvider messenger={ideMessenger}>
      <Provider store={store}>
        <RouterProvider router={router} />
      </Provider>
    </IdeMessengerProvider>,
  );
  return { store, user: userEvent.setup(), ideMessenger };
}

describe("ErrorPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("shows the message as an alert, without the stack", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setup();
    const page = await screen.findByRole("alert");
    expect(page.textContent).toContain("This page could not be shown");
    expect(page.textContent).toContain("Cannot read properties of undefined");
    expect(page.textContent).not.toContain(STACK_MARK);
  });

  it("says what the button does before it is pressed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setup();
    const button = await screen.findByRole("button", {
      name: "Start a new chat",
    });
    expect(button).toBeTruthy();
    expect(screen.getByTestId("error-page").textContent).toContain(
      "closes the chat that was open in this window and clears the input history",
    );
  });

  it("the button clears the input history and goes back to the chat", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem("inputHistory_chat", "[]");
    const { user } = setup();
    await user.click(await screen.findByTestId("error-page-new-chat"));
    expect(localStorage.getItem("inputHistory_chat")).toBeNull();
    expect(await screen.findByTestId("home")).toBeTruthy();
  });

  it("offers a reload that keeps what the window saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem("persist:root", "{}");
    localStorage.setItem("inputHistory_chat", "[]");
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    const { user, ideMessenger } = setup();
    const order: string[] = [];
    vi.spyOn(ideMessenger, "post").mockImplementation((type) => {
      order.push(String(type));
    });
    reload.mockImplementation(() => {
      order.push("reload");
    });
    await user.click(await screen.findByTestId("error-page-reload"));
    expect(order).toEqual(["abortAll", "reload"]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("persist:root")).toBe("{}");
    expect(localStorage.getItem("inputHistory_chat")).toBe("[]");
    vi.unstubAllGlobals();
  });

  it("Copy details puts the message and the stack on the clipboard", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { user } = setup();
    // userEvent installs its own clipboard: replace it after setup
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
    await user.click(await screen.findByTestId("error-page-copy"));
    expect(writeText).toHaveBeenCalledTimes(1);
    const text = String(writeText.mock.calls[0][0]);
    expect(text).toContain("Cannot read properties of undefined");
    expect(text).toContain(STACK_MARK);
    expect(await screen.findByText("Copied")).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
