// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { AssistantUnrolled } from "@continuedev/config-yaml";
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockedFunction,
} from "vitest";

import { handleSlashCommands } from "./slashCommands.js";

// Mock the services
vi.mock("./services/index.js", () => ({
  services: {
    config: {
      getState: vi.fn(),
    },
    model: {
      getModelInfo: vi.fn(),
      isReady: vi.fn(() => false),
      getState: vi.fn(() => ({ model: null, reasoningEffort: "medium" })),
      getReasoningEffort: vi.fn(() => "medium"),
      setReasoningEffort: vi.fn(),
    },
  },
  reloadService: vi.fn(),
  SERVICE_NAMES: {
    AUTH: "AUTH",
  },
}));

// Mock commands
vi.mock("./commands/commands.js", () => ({
  getAllSlashCommands: vi.fn(() => []),
}));

// Mock logger to avoid file system operations
vi.mock("./util/logger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock env.js to avoid file operations
vi.mock("./env.js", () => ({
  env: {
    continueHome: "/home/test/.continue",
  },
}));

// Mock os and path
vi.mock("os", () => ({
  default: {
    homedir: vi.fn(() => "/home/test"),
  },
  homedir: vi.fn(() => "/home/test"),
}));

vi.mock("path", () => ({
  default: {
    join: vi.fn((...parts) => parts.join("/")),
    isAbsolute: vi.fn((p: string) => p.startsWith("/")),
    resolve: vi.fn((...parts) => parts.join("/")),
  },
  join: vi.fn((...parts) => parts.join("/")),
  isAbsolute: vi.fn((p: string) => p.startsWith("/")),
  resolve: vi.fn((...parts) => parts.join("/")),
}));

// Mock markdown skills to keep skill handling deterministic (no fs reads)
vi.mock("./util/loadMarkdownSkills.js", () => ({
  loadMarkdownSkills: vi.fn(async () => ({
    skills: [
      {
        name: "Test Skill",
        description: "A test skill",
        path: ".continue/skills/test-skill/SKILL.md",
        content: "skill body",
        files: [],
      },
    ],
    errors: [],
  })),
}));

// Mock history manager to avoid file system operations
vi.mock("core/util/history.js", () => ({
  default: {
    list: vi.fn(() => []),
    load: vi.fn(() => ({ history: [] })),
    save: vi.fn(),
  },
}));

// Mock session functions
vi.mock("./session.js", () => ({
  getSessionFilePath: vi.fn(
    () => "/home/test/.continue/cli-sessions/continue-cli-pid-12345.json",
  ),
  hasSession: vi.fn(() => false),
  getCurrentSession: vi.fn(() => {
    throw new Error("Session not available");
  }),
  updateSessionTitle: vi.fn(),
}));

describe("slashCommands", () => {
  const mockAssistant: AssistantUnrolled = {
    name: "test-assistant",
    version: "1.0.0",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("handleSlashCommands", () => {
    it("should handle /help command", async () => {
      const result = await handleSlashCommands("/help", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain("Keyboard Shortcuts:");
      expect(result?.output).toContain("Navigation:");
      expect(result?.output).toContain("\u2191/\u2193");
      expect(result?.output).toContain("Tab");
      expect(result?.output).toContain("Enter");
      expect(result?.output).toContain("Shift+Enter");
      expect(result?.output).toContain("Controls:");
      expect(result?.output).toContain("Ctrl+C");
      expect(result?.output).toContain("Ctrl+D");
      expect(result?.output).toContain("Ctrl+L");
      expect(result?.output).toContain("Shift+Tab");
      expect(result?.output).toContain("Esc");
      expect(result?.output).toContain("Special Characters:");
      expect(result?.output).toContain("@");
      expect(result?.output).toContain("/");
      expect(result?.exit).toBeUndefined();
    });

    it("should handle /info command and show config info", async () => {
      const { services } = await import("./services/index.js");

      (
        services.config.getState as MockedFunction<
          typeof services.config.getState
        >
      ).mockReturnValue({
        config: null,
        configPath: "/test/config.yaml",
      });

      const result = await handleSlashCommands("/info", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain("Configuration:");
      expect(result?.output).toContain("/test/config.yaml");
      expect(result?.output).toContain("Session:");
      expect(result?.output).toContain("Session not available");
      expect(result?.exit).toBe(false);
    });

    it("should handle /info command when config not found", async () => {
      const { services } = await import("./services/index.js");

      (
        services.config.getState as MockedFunction<
          typeof services.config.getState
        >
      ).mockReturnValue({
        config: null,
        configPath: undefined,
      });

      const result = await handleSlashCommands("/info", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain("Configuration:");
      expect(result?.output).toContain("Config not found");
      expect(result?.exit).toBe(false);
    });

    it("should handle /info command with config path", async () => {
      const { services } = await import("./services/index.js");

      (
        services.config.getState as MockedFunction<
          typeof services.config.getState
        >
      ).mockReturnValue({
        config: null,
        configPath: "/custom/config.yaml",
      });

      const result = await handleSlashCommands("/info", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain("Configuration:");
      expect(result?.output).toContain("/custom/config.yaml");
      expect(result?.exit).toBe(false);
    });

    it("should handle config service errors gracefully", async () => {
      const { services } = await import("./services/index.js");

      (
        services.config.getState as MockedFunction<
          typeof services.config.getState
        >
      ).mockImplementation(() => {
        throw new Error("Service not ready");
      });

      const result = await handleSlashCommands("/info", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain("Configuration service not available");
    });

    it("should use test session directory when in test mode", async () => {
      const { services } = await import("./services/index.js");
      const { getSessionFilePath, getCurrentSession } =
        await import("./session.js");

      // Mock the session functions for this specific test
      (getSessionFilePath as any).mockReturnValue(
        "/test-home/.continue/cli-sessions/continue-cli-test-123.json",
      );
      (getCurrentSession as any).mockReturnValue({
        sessionId: "test-123",
        title: "Test Session",
      });

      (
        services.config.getState as MockedFunction<
          typeof services.config.getState
        >
      ).mockReturnValue({
        config: null,
        configPath: undefined,
      });

      const result = await handleSlashCommands("/info", mockAssistant);

      expect(result?.output).toContain("Session:");
      expect(result?.output).toContain("Test Session");
      expect(result?.output).toContain("/test-home/.continue/cli-sessions/");
      expect(result?.output).toContain(".json");
    });

    it("should handle /title command with valid title", async () => {
      const { updateSessionTitle } = await import("./session.js");

      const result = await handleSlashCommands(
        "/title My New Session Title",
        mockAssistant,
      );

      expect(updateSessionTitle).toHaveBeenCalledWith("My New Session Title");
      expect(result).toBeDefined();
      expect(result?.output).toContain(
        'Session title updated to: "My New Session Title"',
      );
      expect(result?.exit).toBe(false);
    });

    it("should handle /title command with empty title", async () => {
      const result = await handleSlashCommands("/title", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain(
        "Please provide a title. Usage: /title <your title>",
      );
      expect(result?.exit).toBe(false);
    });

    it("should handle /title command with whitespace-only title", async () => {
      const result = await handleSlashCommands("/title   ", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain(
        "Please provide a title. Usage: /title <your title>",
      );
      expect(result?.exit).toBe(false);
    });

    it("should handle /title command when session update fails", async () => {
      const { updateSessionTitle } = await import("./session.js");

      (updateSessionTitle as any).mockImplementation(() => {
        throw new Error("Failed to save session");
      });

      const result = await handleSlashCommands(
        "/title Test Title",
        mockAssistant,
      );

      expect(result).toBeDefined();
      expect(result?.output).toContain(
        "Failed to update title: Failed to save session",
      );
      expect(result?.exit).toBe(false);
    });

    it("should handle /rename as an alias for /title", async () => {
      const { updateSessionTitle } = await import("./session.js");
      (updateSessionTitle as any).mockReset();

      const result = await handleSlashCommands(
        "/rename My Renamed Session",
        mockAssistant,
      );

      expect(updateSessionTitle).toHaveBeenCalledWith("My Renamed Session");
      expect(result).toBeDefined();
      expect(result?.output).toContain(
        'Session title updated to: "My Renamed Session"',
      );
      expect(result?.exit).toBe(false);
    });

    it("should handle custom assistant prompts", async () => {
      const assistantWithPrompts: AssistantUnrolled = {
        ...mockAssistant,
        prompts: [
          {
            name: "explain",
            description: "Explain the code",
            prompt: "Please explain the following code:",
          },
        ],
      };

      const result = await handleSlashCommands(
        "/explain some code",
        assistantWithPrompts,
      );

      expect(result).toBeDefined();
      expect(result?.newInput).toBe(
        "Please explain the following code:some code",
      );
    });

    it("should handle invokable rules", async () => {
      const assistantWithRules: AssistantUnrolled = {
        ...mockAssistant,
        rules: [
          {
            name: "review",
            description: "Review this code",
            rule: "Perform a code review on the following:",
            invokable: true,
          },
        ],
      };

      const result = await handleSlashCommands(
        "/review some code",
        assistantWithRules,
      );

      expect(result).toBeDefined();
      expect(result?.newInput).toBe(
        "Perform a code review on the following: some code",
      );
    });

    it("should not treat non-invokable rules as slash commands", async () => {
      const assistantWithNonInvokableRule: AssistantUnrolled = {
        ...mockAssistant,
        rules: [
          {
            name: "regular",
            description: "A regular rule",
            rule: "This is a regular rule",
            invokable: false,
          },
        ],
      };

      const result = await handleSlashCommands(
        "/regular",
        assistantWithNonInvokableRule,
      );

      // Should return null because the rule is not invokable
      expect(result).toBeNull();
    });

    it("should handle invokable rules from hub (string rules ignored)", async () => {
      const assistantWithMixedRules: AssistantUnrolled = {
        ...mockAssistant,
        rules: [
          "string rule",
          {
            name: "analyze",
            description: "Analyze code patterns",
            rule: "Analyze the following code for patterns:",
            invokable: true,
          },
        ],
      };

      const result = await handleSlashCommands(
        "/analyze my code",
        assistantWithMixedRules,
      );

      expect(result).toBeDefined();
      expect(result?.newInput).toBe(
        "Analyze the following code for patterns: my code",
      );
    });

    it("should not resolve a skill name as a slash command", async () => {
      const result = await handleSlashCommands(
        "/skill-test-skill",
        mockAssistant,
      );

      // スキル名はスラッシュコマンドとして扱わず、通常のテキストとして扱う
      expect(result).toBeNull();
    });

    it("should still list skills with the /skills command", async () => {
      const result = await handleSlashCommands("/skills", mockAssistant);

      expect(result).toBeDefined();
      expect(result?.output).toContain("Test Skill");
      expect(result?.output).toContain("A test skill");
      expect(result?.exit).toBe(false);
    });
  });

  describe("handleReasoning (/reasoning_effort)", () => {
    it("shows usage and options including none when no argument", async () => {
      const result = await handleSlashCommands(
        "/reasoning_effort",
        mockAssistant,
      );

      expect(result).toBeDefined();
      expect(result?.exit).toBe(false);
      expect(result?.output).toContain("Usage: /reasoning_effort");
      expect(result?.output).toContain("none");
      expect(result?.output).toContain("(thinking off)");
    });

    it("reports model service not ready when setting without ready service", async () => {
      const { services } = await import("./services/index.js");

      const result = await handleSlashCommands(
        "/reasoning_effort high",
        mockAssistant,
      );

      expect(result?.output).toContain("Model service is not ready");
      expect(
        (services.model.setReasoningEffort as MockedFunction<() => void>).mock
          .calls,
      ).toHaveLength(0);
    });

    it("sets reasoning effort when model service is ready", async () => {
      const { services } = await import("./services/index.js");
      (
        services.model.isReady as MockedFunction<() => boolean>
      ).mockReturnValueOnce(true);
      (
        services.model.getState as MockedFunction<() => unknown>
      ).mockReturnValueOnce({
        model: { provider: "llama.cpp" },
        reasoningEffort: "medium",
      });

      const result = await handleSlashCommands(
        "/reasoning_effort high",
        mockAssistant,
      );

      expect(
        services.model.setReasoningEffort as MockedFunction<
          (e: unknown) => void
        >,
      ).toHaveBeenCalledWith("high");
      expect(result?.output).toContain("Reasoning effort set to: high");
    });

    it('accepts "none" as explicit thinking off', async () => {
      const { services } = await import("./services/index.js");
      (
        services.model.isReady as MockedFunction<() => boolean>
      ).mockReturnValueOnce(true);
      (
        services.model.getState as MockedFunction<() => unknown>
      ).mockReturnValueOnce({
        model: { provider: "llama.cpp" },
        reasoningEffort: "medium",
      });

      const result = await handleSlashCommands(
        "/reasoning_effort none",
        mockAssistant,
      );

      expect(
        services.model.setReasoningEffort as MockedFunction<
          (e: unknown) => void
        >,
      ).toHaveBeenCalledWith("none");
      expect(result?.output).toContain("Reasoning effort set to: none");
    });

    it("no longer accepts reset (concept removed)", async () => {
      const result = await handleSlashCommands(
        "/reasoning_effort reset",
        mockAssistant,
      );

      expect(result?.output).toContain("Unknown reasoning effort: reset");
    });

    it("rejects unknown effort values", async () => {
      const result = await handleSlashCommands(
        "/reasoning_effort bogus",
        mockAssistant,
      );

      expect(result?.output).toContain("Unknown reasoning effort: bogus");
      expect(result?.output).toContain("Available options:");
    });
  });
});
