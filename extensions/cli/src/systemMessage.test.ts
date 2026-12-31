// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChatHistoryItem } from "core/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serviceContainer } from "./services/ServiceContainer.js";

// Use the actual implementation instead of the mocked one
vi.unmock("./systemMessage.js");
const { constructSystemMessage } = await import("./systemMessage.js");

// Mock the service container to avoid "No factory registered for service 'config'" error
vi.mock("./services/ServiceContainer.js", () => ({
  serviceContainer: {
    get: vi.fn().mockResolvedValue({ config: { rules: [] } }),
    set: vi.fn(),
  },
}));

// Mock processRule to avoid file system operations in tests
vi.mock("./hubLoader.js", () => ({
  processRule: vi
    .fn()
    .mockImplementation((spec: string) => Promise.resolve(spec)),
}));

// 計画モードの強制はツールポリシー(PLAN_MODE_POLICIES)が担うため、
// 説明文言はタグと一文のみに縮約された。
const PLAN_MODE_STRING = '<context name="計画モード">';
const PLAN_MODE_TEXT = "計画モード(Plan Mode)";

describe("constructSystemMessage", () => {
  it("should return base system message with rules when additionalRules is provided", async () => {
    const rules = ["These are the rules for the assistant."];
    const result = await constructSystemMessage("normal", rules);

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).toContain('<context name="userルール">');
    expect(result).toContain(rules[0]);
    expect(result).toContain("</context>");
  });

  it("should return base system message with agent content when no rules but agent file exists", async () => {
    // The implementation checks for agent files like AGENTS.md which exists in this project
    const result = await constructSystemMessage("normal");

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).toContain('<context name="userルール">');
    expect(result).toContain("AGENTS.md");
  });

  it("should omit environment and git status from the base system message", async () => {
    const result = await constructSystemMessage("normal");

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).not.toContain("<env>");
    expect(result).not.toContain('<context name="gitStatus">');
    expect(result).not.toContain("ワーキングディレクトリ:");
    expect(result).not.toContain("プラットフォーム:");
    expect(result).not.toContain("日付:");
  });

  it("should handle whitespace-only rules message", async () => {
    const result = await constructSystemMessage("normal", ["   "]);

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).toContain('<context name="userルール">');
  });

  it("should format rules section correctly", async () => {
    const rulesMessage = "Rule 1: Do this\nRule 2: Do that";
    const result = await constructSystemMessage("normal", [rulesMessage]);

    expect(result).toContain('<context name="userルール">');
    expect(result).toContain(rulesMessage);
    expect(result).toContain("</context>");
  });

  it("should handle multiline rules message", async () => {
    const rulesMessage = `Rule 1: First rule
Rule 2: Second rule
Rule 3: Third rule`;
    const result = await constructSystemMessage("normal", [rulesMessage]);

    expect(result).toContain(rulesMessage);
    expect(result).toContain('<context name="userルール">');
    expect(result).toContain("</context>");
  });

  it("should handle special characters in rules message", async () => {
    const rulesMessage = "Rule with <special> characters & symbols!";
    const result = await constructSystemMessage("normal", [rulesMessage]);

    expect(result).toContain(rulesMessage);
    expect(result).toContain('<context name="userルール">');
  });

  it("should handle very long rules message", async () => {
    const rulesMessage = "A".repeat(1000);
    const result = await constructSystemMessage("normal", [rulesMessage]);

    expect(result).toContain(rulesMessage);
    expect(result).toContain('<context name="userルール">');
  });

  it("should combine rules and agent content when both are present", async () => {
    const rulesMessage = "These are the rules.";
    const result = await constructSystemMessage("normal", [rulesMessage]);

    expect(result).toContain('<context name="userルール">');
    expect(result).toContain(rulesMessage);
    expect(result).toContain("AGENTS.md");
    expect(result).toContain("</context>");
  });

  it("should add headless mode instructions when headless is true", async () => {
    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      true,
    );

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).toContain("即時モード(Headless Mode)");
    expect(result).toContain("最終回答のみを提供する");
    expect(result).toContain("説明・推論・追加のコメントは含めない");
  });

  it("should not add headless mode instructions when headless is false", async () => {
    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      false,
    );

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).not.toContain("即時モード(Headless Mode)");
    expect(result).not.toContain("最終回答のみを提供する");
  });

  it("should not add headless mode instructions when headless is undefined", async () => {
    const result = await constructSystemMessage("normal");

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).not.toContain("即時モード(Headless Mode)");
    expect(result).not.toContain("最終回答のみを提供する");
  });

  it("should add JSON format instructions when format is json", async () => {
    const result = await constructSystemMessage("normal", undefined, "json");

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).toContain("assistantはJSONモードである");
    expect(result).toContain("有効なJSONでなければならない");
    expect(result).toContain("JSON.parse()");
  });

  it("should add plan mode instructions when mode is plan", async () => {
    const result = await constructSystemMessage(
      "plan",
      undefined,
      undefined,
      false,
    );

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).toContain(PLAN_MODE_STRING);
    expect(result).toContain(PLAN_MODE_TEXT);
  });

  it("should not add plan mode instructions when mode is not plan", async () => {
    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      false,
    );

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).not.toContain(PLAN_MODE_STRING);
    expect(result).not.toContain(PLAN_MODE_TEXT);
  });

  it("should not add plan mode instructions when mode is normal", async () => {
    const result = await constructSystemMessage("normal");

    expect(result).toContain("assistantはContinue CLIである");
    expect(result).not.toContain(PLAN_MODE_STRING);
    expect(result).not.toContain(PLAN_MODE_TEXT);
  });

  it("should include basic plan mode description", async () => {
    const result = await constructSystemMessage(
      "plan",
      undefined,
      undefined,
      false,
    );

    expect(result).toContain(PLAN_MODE_STRING);
    expect(result).toContain(PLAN_MODE_TEXT);
    expect(result).toContain("</context>");
  });

  it("should combine plan mode with headless mode instructions", async () => {
    const result = await constructSystemMessage(
      "plan",
      undefined,
      undefined,
      true,
    );

    expect(result).toContain("即時モード(Headless Mode)");
    expect(result).toContain(PLAN_MODE_STRING);
    expect(result).toContain(PLAN_MODE_TEXT);
  });

  it("should combine plan mode with JSON format instructions", async () => {
    const result = await constructSystemMessage(
      "plan",
      undefined,
      "json",
      false,
    );

    expect(result).toContain("assistantはJSONモードである");
    expect(result).toContain(PLAN_MODE_STRING);
    expect(result).toContain(PLAN_MODE_TEXT);
  });
});

describe("constructSystemMessage globs / regex rule auto-application", () => {
  const mockConfigRules = (rules: unknown[]) => {
    vi.mocked(serviceContainer.get).mockResolvedValue({
      config: { rules },
    });
  };

  beforeEach(() => {
    mockConfigRules([]);
  });

  const userHistory = (content: string): ChatHistoryItem[] => [
    { message: { role: "user", content }, contextItems: [] },
  ];

  it("applies a globs rule when the latest user message references a matching file", async () => {
    mockConfigRules([
      {
        name: "TS Rule",
        rule: "TS-RULE-TEXT",
        globs: "**/*.ts",
        alwaysApply: false,
      },
    ]);

    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      undefined,
      userHistory("直して\n```ts src/foo.ts\nconst x = 1;\n```"),
    );

    expect(result).toContain("TS-RULE-TEXT");
  });

  it("does not apply a globs rule when no referenced file matches", async () => {
    mockConfigRules([
      {
        name: "TS Rule",
        rule: "TS-RULE-TEXT",
        globs: "**/*.ts",
        alwaysApply: false,
      },
    ]);

    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      undefined,
      userHistory("```md docs/readme.md\n# Title\n```"),
    );

    expect(result).not.toContain("TS-RULE-TEXT");
  });

  it("applies a regex rule when a context item content matches", async () => {
    mockConfigRules([
      {
        name: "Hook Rule",
        rule: "HOOK-RULE-TEXT",
        regex: ["useEffect"],
        alwaysApply: false,
      },
    ]);

    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      undefined,
      [
        {
          message: { role: "user", content: "check this component" },
          contextItems: [
            {
              id: { providerTitle: "test", itemId: "1" },
              name: "comp.tsx",
              description: "",
              content: "useEffect(() => {}, []);",
              uri: { type: "file", value: "src/comp.tsx" },
            },
          ],
        },
      ],
    );

    expect(result).toContain("HOOK-RULE-TEXT");
  });

  it("does not auto-apply an alwaysApply:false rule without globs or regex", async () => {
    mockConfigRules([
      {
        name: "Manual Rule",
        rule: "MANUAL-RULE-TEXT",
        alwaysApply: false,
      },
    ]);

    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      undefined,
      userHistory("```ts src/foo.ts\nconst x = 1;\n```"),
    );

    expect(result).not.toContain("MANUAL-RULE-TEXT");
  });

  it("does not auto-apply invokable rules", async () => {
    mockConfigRules([
      {
        name: "Slash Rule",
        rule: "SLASH-RULE-TEXT",
        globs: "**/*.ts",
        alwaysApply: false,
        invokable: true,
      },
    ]);

    const result = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      undefined,
      userHistory("```ts src/foo.ts\nconst x = 1;\n```"),
    );

    expect(result).not.toContain("SLASH-RULE-TEXT");
  });

  it("does not apply globs rules when no chat history is given", async () => {
    mockConfigRules([
      {
        name: "TS Rule",
        rule: "TS-RULE-TEXT",
        globs: "**/*.ts",
        alwaysApply: false,
      },
    ]);

    const result = await constructSystemMessage("normal");

    expect(result).not.toContain("TS-RULE-TEXT");
  });
});
