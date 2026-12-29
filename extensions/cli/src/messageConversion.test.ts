// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChatHistoryItem } from "core/index.js";
import { convertFromUnifiedHistory } from "core/util/messageConversion.js";

describe("convertFromUnifiedHistory", () => {
  it("should expand contextItems into user message content", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: {
          role: "user",
          content: "Please review @test-file.txt",
        },
        contextItems: [
          {
            id: {
              providerTitle: "file",
              itemId: "550e8400-e29b-41d4-a716-446655440000",
            },
            content: "console.log('Hello, world!');",
            name: "test-file.txt",
            description: "File: test-file.txt",
            uri: {
              type: "file",
              value: "file:///Users/user/test-file.txt",
            },
          },
        ],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: "user",
      content:
        "<context name=\"test-file.txt\">\nconsole.log('Hello, world!');\n</context>\n\nPlease review @test-file.txt",
    });
  });

  it("should handle user messages without contextItems", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: {
          role: "user",
          content: "Hello",
        },
        contextItems: [],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: "user",
      content: "Hello",
    });
  });

  it("should handle multiple contextItems", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: {
          role: "user",
          content: "Compare @file1.js and @file2.js",
        },
        contextItems: [
          {
            id: {
              providerTitle: "file",
              itemId: "550e8400-e29b-41d4-a716-446655440000",
            },
            content: "const a = 1;",
            name: "file1.js",
            description: "File: file1.js",
            uri: {
              type: "file",
              value: "file:///Users/user/file1.js",
            },
          },
          {
            id: {
              providerTitle: "file",
              itemId: "550e8400-e29b-41d4-a716-446655440001",
            },
            content: "const b = 2;",
            name: "file2.js",
            description: "File: file2.js",
            uri: {
              type: "file",
              value: "file:///Users/user/file2.js",
            },
          },
        ],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: "user",
      content:
        '<context name="file1.js">\nconst a = 1;\n</context>\n\n<context name="file2.js">\nconst b = 2;\n</context>\n\nCompare @file1.js and @file2.js',
    });
  });

  it("should not expand contextItems for non-user messages", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: {
          role: "assistant",
          content: "Here's the analysis",
        },
        contextItems: [
          {
            id: {
              providerTitle: "file",
              itemId: "550e8400-e29b-41d4-a716-446655440000",
            },
            content: "some content",
            name: "file.txt",
            description: "File: file.txt",
            uri: {
              type: "file",
              value: "file:///Users/user/file.txt",
            },
          },
        ],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: "assistant",
      content: "Here's the analysis",
    });
  });

  it("should merge thinking message into following assistant message as reasoning_content", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: { role: "user", content: "質問" },
        contextItems: [],
      },
      {
        message: { role: "thinking", content: "まず状況を整理しよう" },
        contextItems: [],
      },
      {
        message: { role: "assistant", content: "回答です" },
        contextItems: [],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    // thinking項目は単独送信されず後続assistantへマージされるため、user+assistantの2件
    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({
      role: "assistant",
      content: "回答です",
      reasoning_content: "まず状況を整理しよう",
    });
  });

  it("should merge thinking signature into assistant as reasoning_signature", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: { role: "user", content: "質問" },
        contextItems: [],
      },
      {
        message: {
          role: "thinking",
          content: "Anthropicの思考",
          signature: "sig_abc",
        },
        contextItems: [],
      },
      {
        message: { role: "assistant", content: "回答です" },
        contextItems: [],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result[1]).toEqual({
      role: "assistant",
      content: "回答です",
      reasoning_content: "Anthropicの思考",
      reasoning_signature: "sig_abc",
    });
  });

  it("should attach reasoning_content to assistant message with tool calls", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: { role: "thinking", content: "ツールを使う必要がある" },
        contextItems: [],
      },
      {
        message: {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tc-1",
              type: "function",
              function: { name: "run_command", arguments: "{}" },
            },
          ],
        },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: "tc-1",
            toolCall: {
              id: "tc-1",
              type: "function",
              function: { name: "run_command", arguments: "{}" },
            },
            status: "done",
            parsedArgs: {},
            output: [
              {
                content: "ok",
                name: "Tool Result",
                description: "Tool execution result",
              },
            ],
          },
        ],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result[0]).toEqual({
      role: "assistant",
      content: "",
      reasoning_content: "ツールを使う必要がある",
      tool_calls: [
        {
          id: "tc-1",
          type: "function",
          function: { name: "run_command", arguments: "{}" },
        },
      ],
    });
    // tool結果は従来どおり後続に続く
    expect(result[1]).toEqual({
      role: "tool",
      content: "ok",
      tool_call_id: "tc-1",
    });
  });

  it("should drop a thinking message that has no following assistant message", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: { role: "user", content: "hi" },
        contextItems: [],
      },
      {
        message: { role: "thinking", content: "孤独な思考" },
        contextItems: [],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ role: "user", content: "hi" });
  });

  it("should not attach reasoning_content when previous message is not thinking", () => {
    const historyItems: ChatHistoryItem[] = [
      {
        message: { role: "assistant", content: "直前のassistant" },
        contextItems: [],
      },
      {
        message: { role: "assistant", content: "次のassistant" },
        contextItems: [],
      },
    ];

    const result = convertFromUnifiedHistory(historyItems);

    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({ role: "assistant", content: "次のassistant" });
    expect((result[1] as any).reasoning_content).toBeUndefined();
  });
});
