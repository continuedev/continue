import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));
vi.mock("./util/errorHandling", () => ({ handleLLMError: async () => false }));

import { VsCodeWebviewProtocol } from "./webviewProtocol";

/**
 * A webview whose page can still be loading. As in the editor, what is posted
 * to a page that has no listener yet is gone.
 */
function panel() {
  const hostListeners = new Set<(msg: any) => unknown>();
  const seen: { messageType: string; data: any; messageId: string }[] = [];
  let loaded = false;
  const webview = {
    postMessage: (m: any) => {
      if (loaded) seen.push(m);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: (handler: (msg: any) => unknown) => {
      hostListeners.add(handler);
      return { dispose: () => hostListeners.delete(handler) };
    },
  };
  const fromPage = (msg: any) => {
    for (const handler of [...hostListeners]) void handler(msg);
  };
  return {
    webview: webview as any,
    seen,
    types: () => seen.map((m) => m.messageType),
    /** The page's listeners are registered; it has not said so yet */
    mount: () => {
      loaded = true;
    },
    /** The page's listeners are registered, and it says so */
    load: () => {
      loaded = true;
      fromPage({ messageType: "gui/ready", messageId: "ready" });
    },
    reply: (messageId: string, data: unknown) =>
      fromPage({ messageType: "reply", messageId, data }),
  };
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  log = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const logged = () =>
  log.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");

describe("a message for a chat page that is still loading", () => {
  it("is delivered once the page says it listens, and its answer comes back", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;

    const answer = protocol.request("focusEdit", undefined);
    await vi.advanceTimersByTimeAsync(2000);
    page.load();

    expect(page.types()).toEqual(["focusEdit"]);
    page.reply(page.seen[0].messageId, "done");
    await expect(answer).resolves.toBe("done");
  });

  it("is delivered in the order sent, when the panel does not exist yet", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();

    void protocol.request("addToChat", { data: [] });
    await vi.advanceTimersByTimeAsync(600);
    protocol.webview = page.webview;
    void protocol.request("highlightedCode", {
      rangeInFileWithContents: {} as any,
    });
    await vi.advanceTimersByTimeAsync(600);
    page.load();
    await vi.advanceTimersByTimeAsync(20_000);

    expect(page.types()).toEqual(["addToChat", "highlightedCode"]);
  });

  it("is replaced, not repeated, by a later one of its kind", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;

    const first = protocol.request("focusEdit", undefined);
    void protocol.request("setTheme", { theme: "old" });
    const second = protocol.request("focusEdit", undefined);
    void protocol.request("setTheme", { theme: "new" });
    page.load();

    expect(page.types()).toEqual(["focusEdit", "setTheme"]);
    expect(page.seen[1].data).toEqual({ theme: "new" });
    page.reply(page.seen[0].messageId, "done");
    await expect(Promise.all([first, second])).resolves.toEqual([
      "done",
      "done",
    ]);
  });

  it("drops an edit request that leaving edit mode cancels", () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;

    void protocol.request("focusEdit", undefined);
    void protocol.request("exitEditMode", undefined);
    page.load();

    expect(page.types()).toEqual(["exitEditMode"]);
  });

  it("asks a page that has not said it listens what is on screen", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;
    page.mount();

    const answer = protocol.request("isContinueInputFocused", undefined, false);

    expect(page.types()).toEqual(["isContinueInputFocused"]);
    page.reply(page.seen[0].messageId, true);
    await expect(answer).resolves.toBe(true);
  });

  it("does not hold a question a loading page cannot hear, and soon answers undefined", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;

    const answer = protocol.request(
      "getWebviewHistoryLength",
      undefined,
      false,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(answer).resolves.toBeUndefined();
    page.load();
    expect(page.types()).toEqual([]);
  });

  it("answers at once when there is no panel to ask", async () => {
    const protocol = new VsCodeWebviewProtocol();

    await expect(
      protocol.request("isContinueInputFocused", undefined),
    ).resolves.toBeUndefined();
  });

  it("does not keep everyone waiting on messages a stream has replaced", async () => {
    const protocol = new VsCodeWebviewProtocol();
    let released = 0;

    for (let i = 0; i < 1000; i++) {
      void protocol
        .request("indexProgress", { progress: i } as any)
        .then(() => released++);
    }
    await vi.advanceTimersByTimeAsync(0);

    expect(released).toBeGreaterThanOrEqual(990);
  });

  it("gives no advice about a command for a background message", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const info = vi.mocked(console.log);

    void protocol.request("didCloseFiles", { uris: [] });
    await vi.advanceTimersByTimeAsync(7_500);

    const lines = [...log.mock.calls, ...info.mock.calls]
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(lines).toContain('"didCloseFiles" was not delivered');
    expect(lines).not.toContain("run the command");
  });

  it("says to run the command again for a message a command sent", async () => {
    const protocol = new VsCodeWebviewProtocol();

    void protocol.request("newSession", undefined);
    await vi.advanceTimersByTimeAsync(7_500);

    expect(logged()).toContain("run the command once it shows");
  });

  it("is given up after a minute, with a log line naming it", async () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;

    const answer = protocol.request("focusEdit", undefined);
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(answer).resolves.toBeUndefined();
    expect(logged()).toContain('"focusEdit" was not delivered');
    page.load();
    expect(page.types()).toEqual([]);
  });

  it("is given up, with a log line, when no panel appears", async () => {
    const protocol = new VsCodeWebviewProtocol();

    const answer = protocol.request("newSession", undefined);
    await vi.advanceTimersByTimeAsync(7_500);

    await expect(answer).resolves.toBeUndefined();
    expect(logged()).toContain('"newSession" was not delivered');
  });

  it("keeps the newest fifty, and logs what it lets go", () => {
    const protocol = new VsCodeWebviewProtocol();
    const page = panel();
    protocol.webview = page.webview;

    for (let i = 0; i < 51; i++) {
      void protocol.request("addToChat", { data: [i] as any });
    }
    page.load();

    expect(page.seen).toHaveLength(50);
    expect(page.seen[0].data).toEqual({ data: [1] });
    expect(logged()).toContain('"addToChat" was not delivered');
  });

  it("answers core that an MCP question was not delivered", async () => {
    const protocol = new VsCodeWebviewProtocol();
    protocol.webview = panel().webview;

    const answer = protocol.request("mcp/elicit", {} as any);
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(answer).resolves.toBe("undelivered");
  });

  it("waits for the page of a new panel, and not for one that was ready before", () => {
    const protocol = new VsCodeWebviewProtocol();
    const sidebar = panel();
    const fullScreen = panel();
    protocol.webview = sidebar.webview;
    sidebar.load();

    protocol.webview = fullScreen.webview;
    void protocol.request("setupApiKey", undefined);
    expect(fullScreen.types()).toEqual([]);
    fullScreen.load();
    expect(fullScreen.types()).toEqual(["setupApiKey"]);

    // Back to the sidebar, which does not load again
    protocol.webview = sidebar.webview;
    void protocol.request("addModel", undefined);
    expect(sidebar.types()).toEqual(["addModel"]);
  });

  it("hears a panel that finishes loading while another one is in front", () => {
    const protocol = new VsCodeWebviewProtocol();
    const sidebar = panel();
    protocol.webview = sidebar.webview;
    protocol.webview = panel().webview;
    sidebar.load();

    protocol.webview = sidebar.webview;
    void protocol.request("addModel", undefined);

    expect(sidebar.types()).toEqual(["addModel"]);
  });
});
