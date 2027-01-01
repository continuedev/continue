import { FromWebviewProtocol, ToWebviewProtocol } from "core/protocol";
import { Message } from "core/protocol/messenger";
import { getAuditTrail } from "core/tools/permissions/audit/global";
import { v4 as uuidv4 } from "uuid";
import * as vscode from "vscode";

import { IMessenger } from "../../../core/protocol/messenger";

import {
  DENIED_FROM_WEBVIEW,
  refuseFromWebview,
} from "./extension/webviewMessageGuard";
import { handleLLMError } from "./util/errorHandling";
import { HeldMessage, WebviewOutbox } from "./webviewOutbox";

/**
 * Questions about what is on screen. They are never held: a later answer would
 * describe another moment. A page is on screen before it says `gui/ready` (it
 * loads the config first), so one that has not is still asked, briefly.
 */
const ON_SCREEN_QUERIES: string[] = [
  "isContinueInputFocused",
  "getWebviewHistoryLength",
];
/** How long a page that has not said it listens gets to answer one. */
const ON_SCREEN_ANSWER_MS = 1_000;

/** The sidebar's view or an editor tab: what holds a page and shows it. */
type WebviewHolder = Pick<vscode.WebviewView, "webview" | "visible">;

export class VsCodeWebviewProtocol implements IMessenger<
  FromWebviewProtocol,
  ToWebviewProtocol
> {
  listeners = new Map<
    keyof FromWebviewProtocol,
    ((message: Message) => any)[]
  >();

  send(messageType: string, data: any, messageId?: string): string {
    const id = messageId ?? uuidv4();
    this.webview?.postMessage({
      messageType,
      data,
      messageId: id,
    });
    return id;
  }

  on<T extends keyof FromWebviewProtocol>(
    messageType: T,
    handler: (
      message: Message<FromWebviewProtocol[T][0]>,
    ) => Promise<FromWebviewProtocol[T][1]> | FromWebviewProtocol[T][1],
  ): void {
    // A handler here would be reachable from the panel
    if (DENIED_FROM_WEBVIEW.includes(messageType)) {
      throw new Error(`"${messageType}" is not handled from the webview.`);
    }
    if (!this.listeners.has(messageType)) {
      this.listeners.set(messageType, []);
    }
    this.listeners.get(messageType)?.push(handler);
  }

  _webview?: vscode.Webview;
  _webviewListener?: vscode.Disposable;
  /** Called when an existing webview is replaced, so core can abort in-flight work. */
  onWebviewReplaced?: () => void;

  private outbox = new WebviewOutbox();
  /** Webviews whose page has said it listens */
  private readyWebviews = new WeakSet<vscode.Webview>();
  private watchedWebviews = new WeakSet<vscode.Webview>();

  /**
   * Hears the page's `gui/ready`, once per load. Kept for the webview's life,
   * not only while it is the current one: the sidebar can finish loading while
   * the full screen chat is in front, and it does not say so again.
   */
  private watchReady(webview: vscode.Webview): void {
    if (this.watchedWebviews.has(webview)) return;
    this.watchedWebviews.add(webview);
    webview.onDidReceiveMessage((msg) => {
      if (msg?.messageType !== "gui/ready") return;
      this.readyWebviews.add(webview);
      this.sendVisibility(webview);
      this.flushHeld();
    });
  }

  /** Each page's view, asked whether the person can see it */
  private views = new WeakMap<vscode.Webview, WebviewHolder>();

  /**
   * Tells the page of `view` whether the person can see it, when it starts to
   * listen and on every change. Each page hears about its own view, also while
   * another one is the current webview, so this does not go through `request`.
   */
  trackVisibility(
    view: WebviewHolder,
    onDidChange: vscode.Event<unknown> | undefined,
  ): void {
    this.views.set(view.webview, view);
    this.watchReady(view.webview);
    onDidChange?.(() => this.sendVisibility(view.webview));
  }

  /** A page that does not listen yet is told when it says it does. */
  private sendVisibility(webview: vscode.Webview): void {
    const view = this.views.get(webview);
    if (!view || !this.readyWebviews.has(webview)) {
      return;
    }
    const data: ToWebviewProtocol["panelVisibility"][0] = {
      visible: view.visible,
    };
    void webview.postMessage({
      messageType: "panelVisibility",
      data,
      messageId: uuidv4(),
    });
  }

  private flushHeld(): void {
    const webview = this.webview;
    if (!webview || !this.readyWebviews.has(webview)) return;
    this.outbox.flush((message) => this.deliver(message));
  }

  private deliver({ messageType, data, messageId, resolvers }: HeldMessage) {
    this.send(messageType, data, messageId);
    const disposable = this.webview?.onDidReceiveMessage((msg: Message) => {
      if (msg.messageId === messageId) {
        resolvers.forEach((resolve) => resolve(msg.data));
        disposable?.dispose();
      }
    });
    return disposable;
  }

  /** Posts a question now; undefined when the page does not answer soon. */
  private askUnready(message: HeldMessage): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const [resolve] = message.resolvers;
    const disposable = this.deliver({
      ...message,
      resolvers: [
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      ],
    });
    timer = setTimeout(() => {
      disposable?.dispose();
      resolve(undefined);
    }, ON_SCREEN_ANSWER_MS);
  }

  get webview(): vscode.Webview | undefined {
    return this._webview;
  }

  set webview(webView: vscode.Webview) {
    const replaced = !!this._webview && this._webview !== webView;
    this._webview = webView;
    this._webviewListener?.dispose();
    if (replaced) this.onWebviewReplaced?.();

    const handleMessage = async (msg: Message): Promise<void> => {
      if (!("messageType" in msg) || !("messageId" in msg)) {
        throw new Error(`Invalid webview protocol msg: ${JSON.stringify(msg)}`);
      }
      // watchReady has it
      if (msg.messageType === "gui/ready") return;

      const respond = (message: any) =>
        this.send(msg.messageType, message, msg.messageId);

      const refusal = refuseFromWebview(
        msg.messageType,
        msg.data,
        getAuditTrail(),
      );
      if (refusal) {
        console.warn(`Refused webview message: ${msg.messageType}`);
        respond({ done: true, error: refusal, status: "error" });
        return;
      }

      const handlers =
        this.listeners.get(msg.messageType as keyof FromWebviewProtocol) || [];
      for (const handler of handlers) {
        try {
          const response = await handler(msg);
          // For generator types e.g. llm/streamChat
          if (
            response &&
            typeof response[Symbol.asyncIterator] === "function"
          ) {
            let next = await response.next();
            while (!next.done) {
              respond({
                done: false,
                content: next.value,
                status: "success",
              });
              next = await response.next();
            }
            respond({
              done: true,
              content: next.value,
              status: "success",
            });
          } else {
            respond({ done: true, content: response, status: "success" });
          }
        } catch (e: any) {
          if (await handleLLMError(e)) {
            // Respond without an error, so the UI doesn't show the error component
            respond({ done: true, status: "error" });
          }
          let message = e.message;
          respond({ done: true, error: message, status: "error" });

          const stringified = JSON.stringify({ msg }, null, 2);
          console.error(
            `Error handling webview message: ${stringified}\n\n${e}`,
          );

          if (
            stringified.includes("llm/streamChat") ||
            stringified.includes("chatDescriber/describe")
          ) {
            return;
          }

          if (e.cause) {
            if (e.cause.name === "ConnectTimeoutError") {
              message = `Connection timed out. If you expect it to take a long time to connect, you can increase the timeout in your config by setting "requestOptions": { "timeout": 10000 }. You can find the full config reference here: https://b1tninja.github.io/continuous/reference`;
            } else if (e.cause.code === "ECONNREFUSED") {
              message = `Connection was refused. This likely means that there is no server running at the specified URL. If you are running your own server you may need to set the "apiBase" parameter in config.json. For example, you can set up an OpenAI-compatible server like here: https://b1tninja.github.io/continuous/customize/model-providers/top-level/openai#openai-api-compatible-providers`;
            } else {
              message = `The request failed with "${e.cause.name}": ${e.cause.message}. If you're having trouble setting up Continuous, please see the troubleshooting guide for help.`;
            }
          }
        }
      }
    };

    this.watchReady(webView);
    this._webviewListener = this._webview.onDidReceiveMessage(handleMessage);
    this.outbox.webviewAttached();
    this.flushHeld();
  }

  constructor() {}

  invoke<T extends keyof FromWebviewProtocol>(
    messageType: T,
    data: FromWebviewProtocol[T][0],
    messageId?: string,
  ): FromWebviewProtocol[T][1] {
    throw new Error("Method not implemented.");
  }

  onError(handler: (message: Message, error: Error) => void): void {
    throw new Error("Method not implemented.");
  }

  /** True once a webview exists, false when none appeared within `ms`. */
  public async waitForWebview(ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (!this.webview) {
      if (Date.now() >= end) return false;
      await new Promise((res) => setTimeout(res, 250));
    }
    return true;
  }

  /**
   * Sends to the chat once its page listens. `retry: false` sends only to a
   * panel that already exists. Resolves undefined when the message was not
   * delivered (WebviewOutbox logs why).
   */
  public request<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][0],
    retry: boolean = true,
  ): Promise<ToWebviewProtocol[T][1]> {
    return new Promise((resolve) => {
      const message: HeldMessage = {
        messageType,
        data,
        messageId: uuidv4(),
        resolvers: [resolve],
      };
      const webview = this.webview;
      if (webview && this.readyWebviews.has(webview)) {
        this.deliver(message);
      } else if (webview && ON_SCREEN_QUERIES.includes(messageType)) {
        this.askUnready(message);
      } else if (
        !webview &&
        (!retry || ON_SCREEN_QUERIES.includes(messageType))
      ) {
        resolve(undefined as ToWebviewProtocol[T][1]);
      } else {
        this.outbox.add(message, !!webview);
      }
    });
  }
}
