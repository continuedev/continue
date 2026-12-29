// File name: toolExtras.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { ContextItem, Tool as CoreTool } from "core/index.js";

import { CliIde } from "./cliIde.js";
import {
  createCliToolConfig,
  createCoreToolExtras,
  formatCoreContextItems,
  getCoreToolMaxOutputChars,
  runCoreToolImpl,
} from "./toolExtras.js";

const fakeTool = {
  type: "function",
  displayTitle: "Fake",
  readonly: true,
  group: "Built-In",
  function: { name: "fake_tool" },
} as unknown as CoreTool;

describe("createCliToolConfig", () => {
  it("leaves the chat model unset when none is supplied", () => {
    const config = createCliToolConfig(null);
    expect(config.selectedModelByRole.chat).toBeUndefined();
    expect(config.rules).toEqual([]);
  });

  it("keeps a supplied chat model", () => {
    const model = { title: "model-x", contextLength: 128 } as never;
    const config = createCliToolConfig(model);
    expect(config.selectedModelByRole.chat).toBe(model);
  });
});

describe("createCoreToolExtras", () => {
  it("uses the provided ide", () => {
    const ide = new CliIde(process.cwd());
    const extras = createCoreToolExtras({ tool: fakeTool, ide });
    expect(extras.ide).toBe(ide);
    expect(extras.tool).toBe(fakeTool);
    expect(extras.toolCallId).toBeUndefined();
  });

  it("makes an unconnected llm fail loudly when a tool calls it", () => {
    const extras = createCoreToolExtras({ tool: fakeTool });
    const streamChat = extras.llm.streamChat as unknown as () => void;
    expect(streamChat).toThrow(/LLM 接続/);
  });
});

describe("formatCoreContextItems", () => {
  it("returns bare content for a single nameless item", () => {
    const items: ContextItem[] = [{ content: "only content" } as ContextItem];
    expect(formatCoreContextItems(items)).toBe("only content");
  });

  it("labels each item when there are several", () => {
    const items: ContextItem[] = [
      { name: "検索結果", content: "a" },
      { name: "切り詰め警告", content: "b" },
    ] as ContextItem[];
    expect(formatCoreContextItems(items)).toBe(
      "[検索結果]\na\n\n[切り詰め警告]\nb",
    );
  });
});

describe("runCoreToolImpl", () => {
  const impl = async (args: Record<string, unknown>) => [
    {
      name: "結果",
      description: "",
      content: `received:${String(args.value)}`,
    },
  ];

  it("passes args through to the core implementation", async () => {
    const output = await runCoreToolImpl(
      impl,
      { value: 7 },
      { tool: fakeTool },
    );
    expect(output).toBe("[結果]\nreceived:7");
  });

  it("truncates output past the configured limit", async () => {
    const previous = process.env.CONTINUE_CLI_CORE_TOOL_MAX_OUTPUT_LENGTH;
    process.env.CONTINUE_CLI_CORE_TOOL_MAX_OUTPUT_LENGTH = "8";
    try {
      expect(getCoreToolMaxOutputChars()).toBe(8);
      const longImpl = async () => [
        { content: "0123456789".repeat(5) } as ContextItem,
      ];
      const output = await runCoreToolImpl(longImpl, {}, { tool: fakeTool });
      expect(output).toContain("truncated");
      expect(output.length).toBeLessThan(60);
    } finally {
      if (previous === undefined) {
        delete process.env.CONTINUE_CLI_CORE_TOOL_MAX_OUTPUT_LENGTH;
      } else {
        process.env.CONTINUE_CLI_CORE_TOOL_MAX_OUTPUT_LENGTH = previous;
      }
    }
  });
});
