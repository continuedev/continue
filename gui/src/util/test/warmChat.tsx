import { act, cleanup, waitFor } from "@testing-library/react";
import { resetAnnouncer } from "../../components/a11y/announcer";
import { Chat } from "../../pages/gui/Chat";
import { clearDraftsExcept } from "../drafts";
import { addAndSelectMockLlm } from "./config";
import { renderWithProviders } from "./render";

/**
 * What the first render of <Chat /> and the first message sent through it may
 * take in a test file, apart from any test's own timeout.
 *
 * That first pass is a fixed cost of the file, not of the test that happens to
 * come first: measured with the same steps three times in one file, the first
 * pass took 597 ms and the next two 261 and 355 ms on an idle 32-thread
 * machine, and 6.3 to 7.5 s against 3.7 to 5.3 s with 48 busy processes beside
 * it. Left inside the first test it took that test past its 5 s while the
 * tests after it passed.
 */
export const CHAT_WARM_UP_BUDGET_MS = 60_000;

/**
 * Pays the file's first render and first send of <Chat /> in a `beforeAll`
 * with its own budget, then leaves the page, the drafts, the announcer and
 * localStorage as a file finds them when it starts.
 */
export function warmUpChat() {
  beforeAll(async () => {
    const within = { timeout: CHAT_WARM_UP_BUDGET_MS };
    const { ideMessenger, store } = await renderWithProviders(<Chat />);
    await act(async () => {
      addAndSelectMockLlm(store, ideMessenger);
    });
    ideMessenger.chatResponse = [{ role: "assistant", content: "warm" }];
    const input = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-testid="editor-input-main"]',
      );
      if (!found || !("editor" in found)) throw new Error("no main editor yet");
      return found as HTMLElement & {
        editor: { commands: { insertContent(text: string): boolean } };
      };
    }, within);
    await act(async () => {
      input.editor.commands.insertContent("warm up");
    });
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="submit-input-button"]')
        ?.click();
    });
    await waitFor(() => {
      const { history, isStreaming } = store.getState().session;
      if (history.length < 2 || isStreaming) throw new Error("still replying");
    }, within);
    cleanup();
    clearDraftsExcept([]);
    resetAnnouncer();
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
  }, CHAT_WARM_UP_BUDGET_MS);
}
