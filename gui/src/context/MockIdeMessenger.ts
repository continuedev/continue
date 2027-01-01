import { ChatMessage, IDE, PromptLog } from "core";
import {
  FromWebviewProtocol,
  ToCoreProtocol,
  ToWebviewProtocol,
} from "core/protocol";
import { Message } from "core/protocol/messenger";
import {
  GeneratorReturnType,
  GeneratorYieldType,
  WebviewSingleProtocolMessage,
} from "core/protocol/util";
import { IIdeMessenger } from "./IdeMessenger";
import { webviewIde } from "./webviewIde";

type MockResponses = Partial<{
  [K in keyof FromWebviewProtocol]: FromWebviewProtocol[K][1];
}>;

export type MockResponseHandler<T extends keyof FromWebviewProtocol> = (
  input: FromWebviewProtocol[T][0],
) => Promise<FromWebviewProtocol[T][1]>;

type MockResponseHandlers = Partial<{
  [K in keyof FromWebviewProtocol]: MockResponseHandler<K>;
}>;

const DEFAULT_MOCK_CORE_RESPONSES: MockResponses = {
  fileExists: true,
  "commands/list": [],
  "commands/endNotices": { ended: [], known: [] },
  "instructionFiles/state": { withheld: [], notices: [] },
  "projectTrust/ask": { shown: "none" },
  getCurrentFile: {
    isUntitled: false,
    contents: "Current file contents",
    path: "file:///Users/user/workspace1/current_file.py",
  },
  getWorkspaceDirs: [
    "file:///Users/user/workspace1",
    "file:///Users/user/workspace2",
  ],
  "modelCatalog/status": { policy: "ask", refreshHours: 24 },
  "ioMonitor/record": { since: 0, models: [] },
  "modelCatalog/cached": null,
  "model/retirementNotices": { notices: [] },
  "modelCatalog/communityCached": null,
  "history/list": [],
  "history/listTrash": [],
  "history/search": {
    query: "",
    hits: [],
    scanned: 0,
    total: 0,
    skippedLarge: 0,
  },
  "docs/getIndexedPages": [],
  "history/save": undefined,
  "history/saveDelta": { rev: null, needFull: true },
  "history/open": undefined,
  "history/close": undefined,
  "history/lookup": [],
  "history/setRunFields": undefined,
  // No environment by default, so a test's request carries no machine facts
  "environment/session": undefined as never,
  // No editor state and no running commands
  "environment/turnContext": {},
  "policy/save": undefined,
  "policy/preview": {
    before: "",
    after: "",
    changed: false,
    diff: [],
    loosens: [],
  },
  "providers/list": {
    instances: [],
    globalFileUri: "file:///Users/user/.continuous/providers.yaml",
    secureStorageAvailable: true,
  },
  "config/findPlaintextKeys": { keys: [], secureStorageAvailable: true },
  "config/getSerializedProfileInfo": {
    profileId: "local",
    profiles: [],
    result: {
      config: {
        tools: [],
        slashCommands: [],
        contextProviders: [],
        mcpServerStatuses: [],
        modelsByRole: {
          chat: [],
          apply: [],
          edit: [],
          summarize: [],
          autocomplete: [],
          rerank: [],
          embed: [],
          subagent: [],
          reviewer: [],
        },
        selectedModelByRole: {
          chat: null,
          apply: null,
          edit: null,
          summarize: null,
          autocomplete: null,
          rerank: null,
          embed: null,
          subagent: null,
          reviewer: null,
        },
        rules: [],
      },
      errors: [],
      configLoadInterrupted: false,
    },
  },
  "chatDescriber/describe": "Session summary",
  applyToFile: undefined,
  acceptDiff: undefined,
  readFile: "File contents",
  "process/isBackgrounded": false,
  "process/killTerminalProcess": undefined as never,
  "process/markAsBackgrounded": undefined as never,
  "tools/call": {
    contextItems: [
      {
        content: "Tool call executed successfully",
        name: "Tool Result",
        description: "Mock tool result",
      },
    ],
  },
  "context/getSymbolsForFiles": {},
  "tools/preprocessArgs": {
    preprocessedArgs: undefined,
  },
  "llm/compileChat": {
    compiledChatMessages: [],
    didPrune: false,
    contextPercentage: 0.5,
  },
  // No local server in tests: the pre-warm (C106) is skipped
  "llm/prewarm": {
    status: "skipped",
    reason: "unsupported-server",
    detail: "No server in tests",
  },
  "llm/strataMetrics": undefined,
  "llm/recordCapacityOverflow": {},
  "llm/sessionBusy": false,
  "llm/acceptCapacityLimit": false,
  "llm/clearCapacityLimit": false,
  "context/getContextItems": [
    {
      id: {
        providerTitle: "mock",
        itemId: "mock",
      },
      content: "Mock current file content",
      name: "Mock File",
      description: "Mock file for testing",
      uri: {
        type: "file",
        value: "file:///Users/test/mock-file.ts",
      },
    },
  ],
};

const DEFAULT_MOCK_CORE_RESPONSE_HANDLERS: MockResponseHandlers = {
  // As core answers: the list entry, with the archive time when archived
  "history/archive": async ({ id, archived, at }) => ({
    sessionId: id,
    title: "",
    dateCreated: "0",
    workspaceDirectory: "",
    ...(archived && { archived: at ?? Date.now() }),
  }),
  "tools/evaluatePolicy": async (data) => {
    return {
      policy: data.basePolicy,
      displayValue: undefined,
    };
  },
};

const DEFAULT_CHAT_RESPONSE: ChatMessage[] = [
  {
    role: "assistant",
    content: "This is a test",
  },
];
type StreamRequest = ToCoreProtocol["llm/streamChat"][0];

/** Handle returned by `scriptStream`. */
export interface ScriptedStream {
  /** Let the stream run to its end (and let later chunks through). */
  release(): void;
  /** Let the stream pass its current hold, then hold again after the next chunk. */
  releaseOne(): void;
  /** True once this stream's own AbortSignal fired. */
  aborted(): boolean;
  /** True once a request was matched to this script. */
  started(): boolean;
}

interface StreamScript {
  match: (msg: StreamRequest) => boolean;
  chunks: ChatMessage[];
  consumed: boolean;
  aborted: boolean;
  /** Resolvers of the holds currently waiting. */
  waiters: Array<() => void>;
  released: boolean;
  permits: number;
}

/** The text of the last user message of a request ("" when there is none). */
export function lastUserText(msg: StreamRequest): string {
  const messages = msg.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") {
      continue;
    }
    if (typeof m.content === "string") {
      return m.content;
    }
    return m.content
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");
  }
  return "";
}

/** Matcher: the last user message contains `text`. */
export function lastUserMessageIncludes(
  text: string,
): (msg: StreamRequest) => boolean {
  return (msg) => lastUserText(msg).includes(text);
}

export class MockIdeMessenger implements IIdeMessenger {
  ide: IDE;

  constructor() {
    this.ide = webviewIde((messageType, data) =>
      this.request(messageType, data),
    );
  }

  /**
   * Simulates a message being sent from the IDE to the webview
   * @param messageType The type of message to send
   * @param data The data to send with the message
   */
  mockMessageToWebview<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][0],
  ): void {
    // Create a message object that matches what the useWebviewListener hook expects
    const messageData: Message<ToWebviewProtocol[T][0]> = {
      messageType,
      data,
      messageId: `mock-${Date.now()}-${Math.random().toString(36).substring(2)}`,
    };

    // Dispatch a custom message event that the window event listener will pick up
    window.dispatchEvent(
      new MessageEvent("message", {
        data: messageData,
        origin: window.location.origin,
      }),
    );
  }

  responses: MockResponses = { ...DEFAULT_MOCK_CORE_RESPONSES };
  responseHandlers: MockResponseHandlers = {
    ...DEFAULT_MOCK_CORE_RESPONSE_HANDLERS,
  };
  chatResponse: ChatMessage[] = DEFAULT_CHAT_RESPONSE;
  chatStreamDelay: number = 0;
  private streamGate: Promise<void> | null = null;

  /**
   * Hold every chat stream open after the chunk it just yielded until the
   * returned function is called (or the stream is cancelled). Unlike
   * `chatStreamDelay` this does not depend on wall-clock time, so a test that
   * needs "the turn is still running" does not race a slow machine. Once
   * released, later streams are not held.
   */
  holdStream(): () => void {
    let release!: () => void;
    this.streamGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  private async waitForStreamGate(cancelToken: AbortSignal): Promise<void> {
    if (!this.streamGate) {
      return;
    }
    await Promise.race([
      this.streamGate,
      new Promise<void>((resolve) => {
        if (cancelToken.aborted) {
          resolve();
        } else {
          cancelToken.addEventListener("abort", () => resolve(), {
            once: true,
          });
        }
      }),
    ]);
  }

  private scripts: StreamScript[] = [];

  /**
   * Script one chat stream. The first request, in call order, that `match`
   * accepts and no earlier request has claimed gets `chunks`, each held after it
   * is yielded until `release()` (or `releaseOne()` once per chunk) or until
   * that request's own AbortSignal fires. Every script has its own gate, so
   * releasing one never releases another. A request no script accepts behaves
   * as before: `chatResponse` and the shared `holdStream` gate.
   */
  scriptStream(
    match: (msg: StreamRequest) => boolean,
    chunks: ChatMessage[],
  ): ScriptedStream {
    const script: StreamScript = {
      match,
      chunks,
      consumed: false,
      aborted: false,
      waiters: [],
      released: false,
      permits: 0,
    };
    this.scripts.push(script);
    return {
      release: () => {
        script.released = true;
        script.waiters.splice(0).forEach((resolve) => resolve());
      },
      releaseOne: () => {
        const next = script.waiters.shift();
        if (next) {
          next();
        } else {
          script.permits++;
        }
      },
      aborted: () => script.aborted,
      started: () => script.consumed,
    };
  }

  private waitForScript(
    script: StreamScript,
    cancelToken: AbortSignal,
  ): Promise<void> {
    if (script.released || cancelToken.aborted) {
      return Promise.resolve();
    }
    if (script.permits > 0) {
      script.permits--;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      script.waiters.push(resolve);
      cancelToken.addEventListener("abort", () => resolve(), { once: true });
    });
  }

  private async *streamScript(
    script: StreamScript,
    cancelToken: AbortSignal,
  ): AsyncGenerator<ChatMessage[], PromptLog | undefined> {
    const onAbort = () => {
      script.aborted = true;
    };
    if (cancelToken.aborted) {
      onAbort();
    } else {
      cancelToken.addEventListener("abort", onAbort, { once: true });
    }
    try {
      for (const chunk of script.chunks) {
        if (cancelToken.aborted) {
          return undefined;
        }
        yield [chunk];
        await this.waitForScript(script, cancelToken);
      }
      return undefined;
    } finally {
      cancelToken.removeEventListener("abort", onAbort);
    }
  }

  setChatResponseText(text: string): void {
    this.chatResponse = [
      {
        role: "assistant",
        content: text,
      },
    ];
  }

  async *llmStreamChat(
    msg: ToCoreProtocol["llm/streamChat"][0],
    cancelToken: AbortSignal,
  ): AsyncGenerator<ChatMessage[], PromptLog | undefined> {
    const script = this.scripts.find((s) => !s.consumed && s.match(msg));
    if (script) {
      script.consumed = true;
      return yield* this.streamScript(script, cancelToken);
    }
    for (const response of this.chatResponse) {
      if (cancelToken.aborted) {
        console.log("MockIdeMessenger: Stream aborted");
        return undefined;
      }
      console.log(
        "MockIdeMessenger: Yielding chunk",
        JSON.stringify(response, null, 2),
      );
      yield [response];
      await this.waitForStreamGate(cancelToken);
      if (this.chatStreamDelay > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.chatStreamDelay),
        );
      }
    }
    return undefined;
  }

  post<T extends keyof FromWebviewProtocol>(
    messageType: T,
    data: FromWebviewProtocol[T][0],
    messageId?: string,
    attempt?: number,
  ): void {}

  async request<T extends keyof FromWebviewProtocol>(
    messageType: T,
    data: FromWebviewProtocol[T][0],
  ): Promise<WebviewSingleProtocolMessage<T>> {
    if (this.responseHandlers[messageType]) {
      const content = await this.responseHandlers[messageType](data);
      return {
        status: "success",
        content,
        done: true,
      };
    }
    if (messageType in this.responses) {
      const content = this.responses[messageType];
      return {
        status: "success",
        content,
        done: true,
      };
    }
    console.error(messageType);
    throw new Error(
      "MockIdeMessenger: No response handler or response defined for " +
        messageType,
    );
  }

  respond<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][1],
    messageId: string,
  ): void {}

  async *streamRequest<T extends keyof FromWebviewProtocol>(
    messageType: T,
    data: FromWebviewProtocol[T][0],
    cancelToken?: AbortSignal,
  ): AsyncGenerator<
    GeneratorYieldType<FromWebviewProtocol[T][1]>[],
    GeneratorReturnType<FromWebviewProtocol[T][1]> | undefined
  > {
    return undefined;
  }

  resetMocks(): void {
    this.responses = { ...DEFAULT_MOCK_CORE_RESPONSES };
    this.responseHandlers = { ...DEFAULT_MOCK_CORE_RESPONSE_HANDLERS };
    this.chatResponse = DEFAULT_CHAT_RESPONSE;
    this.chatStreamDelay = 0;
    this.streamGate = null;
  }
}
