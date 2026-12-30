import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  ExtensionMode: { Development: 2 },
  Uri: { joinPath: () => ({}) },
  workspace: { onDidChangeConfiguration: () => {}, workspaceFolders: [] },
}));
vi.mock("./util/errorHandling", () => ({ handleLLMError: async () => false }));
vi.mock("./util/getTheme", () => ({ getTheme: () => ({}) }));
vi.mock("./util/util", () => ({
  getExtensionVersion: () => "0",
  getvsCodeUriScheme: () => "vscode",
}));
vi.mock("./util/vscode", () => ({
  getExtensionUri: () => ({}),
  getNonce: () => "nonce",
  getUniqueId: () => "id",
}));
vi.mock("./util/webviewCsp", () => ({
  GUI_WEBVIEW_ENABLE_COMMAND_URIS: [],
  renderWebviewDocument: () => "",
  webviewBootstrapScript: () => "",
  webviewContentSecurityPolicy: () => "",
}));

import { ContinueGUIWebviewViewProvider } from "./ContinueGUIWebviewViewProvider";

/** The sidebar's view or an editor tab, with a page that can be loading */
function holder(event: "onDidChangeVisibility" | "onDidChangeViewState") {
  const fromPage = new Set<(msg: any) => unknown>();
  const onChange = new Set<() => unknown>();
  const heard: boolean[] = [];
  const view = {
    visible: true,
    [event]: (listener: () => unknown) => onChange.add(listener),
    webview: {
      asWebviewUri: () => "",
      postMessage: async (m: any) => {
        if (m.messageType === "panelVisibility") {
          heard.push(m.data.visible);
        }
        return true;
      },
      onDidReceiveMessage: (handler: (msg: any) => unknown) => {
        fromPage.add(handler);
        return { dispose: () => fromPage.delete(handler) };
      },
    },
  };
  return {
    view: view as any,
    heard,
    show: (visible: boolean) => {
      view.visible = visible;
      onChange.forEach((listener) => listener());
    },
    load: () =>
      [...fromPage].forEach((handler) =>
        handler({ messageType: "gui/ready", messageId: "ready" }),
      ),
  };
}

describe("the chat page is told whether its panel is visible", () => {
  let provider: ContinueGUIWebviewViewProvider;
  beforeEach(() => {
    provider = new ContinueGUIWebviewViewProvider("w", {} as any);
  });
  const openSidebar = () => {
    const sidebar = holder("onDidChangeVisibility");
    void provider.resolveWebviewView(sidebar.view, {} as any, {} as any);
    return sidebar;
  };
  const openFullScreen = () => {
    const tab = holder("onDidChangeViewState");
    provider.getSidebarContent(undefined, tab.view, undefined, undefined, true);
    return tab;
  };

  it.each([
    ["the sidebar", openSidebar],
    ["the full screen tab", openFullScreen],
  ])("%s: when the page is ready, and on every change", (_name, open) => {
    const panel = open();
    expect(panel.heard).toEqual([]);
    panel.load();
    expect(panel.heard).toEqual([true]);
    panel.show(false);
    panel.show(true);
    expect(panel.heard).toEqual([true, false, true]);
  });

  it("a page that loads, or loads again, while hidden", () => {
    const sidebar = openSidebar();
    sidebar.show(false);
    expect(sidebar.heard).toEqual([]);
    sidebar.load();
    expect(sidebar.heard).toEqual([false]);
    sidebar.load();
    expect(sidebar.heard).toEqual([false, false]);
  });

  it("each page about its own panel, whichever is in front", () => {
    const sidebar = openSidebar();
    sidebar.load();
    const tab = openFullScreen();
    tab.load();
    sidebar.show(false);
    expect(sidebar.heard).toEqual([true, false]);
    expect(tab.heard).toEqual([true]);
  });
});
