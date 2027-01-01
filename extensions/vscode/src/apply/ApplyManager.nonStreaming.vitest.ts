import { ApplyAbortManager } from "core/edit/applyAbortManager";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A model too fast to stream (mercury): the whole answer is collected first
const model = vi.hoisted(() => ({ stream: undefined as any }));

vi.mock("vscode", () => {
  class Position {
    constructor(
      public line: number,
      public character: number,
    ) {}
  }
  class Range {
    constructor(..._args: unknown[]) {}
  }
  return {
    Position,
    Range,
    window: { showErrorMessage: vi.fn(async () => undefined) },
    env: { openExternal: vi.fn() },
    commands: { executeCommand: vi.fn() },
    Uri: { parse: (s: string) => s },
  };
});
vi.mock("core/edit/lazy/applyCodeBlock", () => ({
  applyCodeBlock: vi.fn(async () => ({ isInstantApply: false })),
}));
vi.mock("core/edit/streamDiffLines", () => ({
  streamDiffLines: (...args: unknown[]) => model.stream(...args),
}));
vi.mock("../diff/vertical/manager", () => ({ VerticalDiffManager: class {} }));
vi.mock("../VsCodeIde", () => ({}));
vi.mock("../webviewProtocol", () => ({}));

import { ApplyManager } from "./ApplyManager";

const URI = "file:///w/a.ts";

function setup() {
  const editor = {
    document: {
      uri: { toString: () => URI, fsPath: "/w/a.ts" },
      version: 1,
      lineCount: 1,
      getText: (range?: unknown) => (range ? "" : "a"),
      lineAt: () => ({ text: "a" }),
    },
    selection: { isEmpty: true },
  };
  const sent: any[] = [];
  const webview = {
    request: vi.fn(async (_type: string, data: any) => {
      sent.push(data);
    }),
  };
  const llm = { model: "mercury", title: "mercury", contextLength: 8000 };
  const manager = new ApplyManager(
    {} as any,
    webview as any,
    { streamDiffLines: vi.fn() } as any,
    {
      loadConfig: async () => ({
        config: { selectedModelByRole: { apply: llm } },
      }),
    } as any,
  );
  vi.spyOn(manager as any, "editorFor").mockReturnValue(editor);
  const apply = () =>
    manager.applyToFile({ streamId: "stream", text: "b", toolCallId: "call" });
  return { apply, sent };
}

describe("an apply whose answer is not streamed", () => {
  beforeEach(() => {
    ApplyAbortManager.getInstance().clear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("gives the model's error to the caller", async () => {
    const { apply } = setup();
    model.stream = async function* () {
      throw new Error("401 invalid key");
    };

    await expect(apply()).rejects.toThrow("401 invalid key");
  });

  it("says so when the model returned no diff at all and threw nothing", async () => {
    const { apply } = setup();
    model.stream = async function* () {
      return;
    };

    await expect(apply()).rejects.toThrow("returned nothing");
  });

  it("closes a stopped apply as rejected, not as an error", async () => {
    const { apply, sent } = setup();
    model.stream = async function* () {
      ApplyAbortManager.getInstance().abort(URI);
      throw new Error("aborted");
    };

    await apply();

    expect(sent.at(-1)).toMatchObject({
      status: "closed",
      rejected: true,
      toolCallId: "call",
      fileContent: "a",
    });
  });
});
