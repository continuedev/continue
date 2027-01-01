import { describe, expect, it, vi } from "vitest";

import type { PackageIdentifier } from "@continuedev/config-yaml";

// Mock heavy dependencies before importing doLoadConfig
const stubConfig = {
  models: [],
  rules: [],
  tools: [],
  slashCommands: [],
  contextProviders: [],
  modelsByRole: { chat: [], edit: [], apply: [], summarize: [], rerank: [] },
  selectedModelByRole: {},
  mcpServerStatuses: [],
  allowAnonymousTelemetry: false,
  experimental: {},
};
const mockLoadYaml = vi.fn().mockResolvedValue({
  config: { ...stubConfig },
  errors: [],
  configLoadInterrupted: false,
});
const mockLoadJson = vi.fn().mockResolvedValue({
  config: { ...stubConfig },
  errors: [],
  configLoadInterrupted: false,
});

vi.mock("../yaml/loadYaml", () => ({
  loadContinueConfigFromYaml: (...args: any[]) => mockLoadYaml(...args),
}));
vi.mock("../load", () => ({
  loadContinueConfigFromJson: (...args: any[]) => mockLoadJson(...args),
}));
vi.mock("../migrateSharedConfig", () => ({
  migrateJsonSharedConfig: vi.fn(),
}));
vi.mock("../getWorkspaceContinueRuleDotFiles", () => ({
  getWorkspaceContinueRuleDotFiles: vi
    .fn()
    .mockResolvedValue({ rules: [], errors: [] }),
}));
vi.mock("../markdown/loadMarkdownRules", () => ({
  loadMarkdownRules: vi.fn().mockResolvedValue({ rules: [], errors: [] }),
}));
vi.mock("../markdown/loadCodebaseRules", () => ({
  CodebaseRulesCache: { getInstance: () => ({ rules: [], errors: [] }) },
}));
vi.mock("../selectedModels", () => ({
  rectifySelectedModelsFromGlobalContext: (c: any) => c,
}));
// What the MCP manager says; a test sets it, and empties it again
const mcp = vi.hoisted(() => ({
  statuses: [] as any[],
  shown: [] as any[],
}));
vi.mock("../../context/mcp/MCPManagerSingleton", () => ({
  MCPManagerSingleton: {
    getInstance: () => ({
      getStatuses: () => mcp.statuses,
      shownStates: () => mcp.shown,
      offeredMarks: () => ({
        changedTools: new Map(),
        pendingTools: new Map(),
      }),
      promptTextCache: new Map(),
    }),
  },
}));
vi.mock("../../tools", () => ({
  getConfigDependentToolDefinitions: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../tools/callTool", () => ({
  encodeMCPToolUri: vi.fn(),
}));
vi.mock("../../tools/mcpToolName", () => ({
  getMCPToolName: vi.fn(),
  assignMcpToolNames: vi.fn(() => []),
}));
vi.mock("../../util/tts", () => ({
  TTS: { setup: vi.fn() },
}));
vi.mock("../../util/GlobalContext", () => ({
  GlobalContext: class {
    get() {
      return {};
    }
    update() {}
  },
}));
vi.mock("../../promptFiles/initPrompt", () => ({
  initSlashCommand: { name: "init", description: "init" },
}));

const mockRetirementWarnings = vi.fn((_models: any[]) => [] as string[]);
vi.mock("../../util/retirementStartup", () => ({
  configRetirementWarnings: (models: any[]) => mockRetirementWarnings(models),
}));

// Mock fs.existsSync to simulate missing file on disk
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: vi.fn().mockReturnValue(false),
    },
  };
});

import { toolParts } from "../../context/mcp/mcpToolPins";
import doLoadConfig from "./doLoadConfig.js";

const mockIde = {
  getIdeInfo: vi.fn().mockResolvedValue({
    ideType: "vscode",
    name: "VS Code",
    version: "1.90.0",
    remoteName: "wsl",
    extensionVersion: "1.3.31",
  }),
  getUniqueId: vi.fn().mockResolvedValue("test-id"),
  getIdeSettings: vi.fn().mockResolvedValue({}),
  showToast: vi.fn(),
  isTelemetryEnabled: vi.fn().mockResolvedValue(true),
  isWorkspaceRemote: vi.fn().mockResolvedValue(true),
} as any;

const mockLlmLogger = {} as any;

describe("doLoadConfig pre-read content bypass", () => {
  it("should use YAML loading when packageIdentifier has pre-read content, even if file does not exist on disk", async () => {
    mockLoadYaml.mockClear();
    mockLoadJson.mockClear();

    const packageIdentifier: PackageIdentifier = {
      uriType: "file",
      fileUri:
        "vscode-remote://wsl+Ubuntu/home/user/.continuous/agents/test.yaml",
      content: "name: Test\nversion: 1.0.0\nschema: v1\n",
    };

    await doLoadConfig({
      ide: mockIde,

      llmLogger: mockLlmLogger,
      profileId: "test-profile",
      overrideConfigYamlByPath: packageIdentifier.fileUri,

      packageIdentifier,
    });

    expect(mockLoadYaml).toHaveBeenCalled();
    expect(mockLoadJson).not.toHaveBeenCalled();
  });

  it("should fall back to JSON loading when no content and file does not exist", async () => {
    mockLoadYaml.mockClear();
    mockLoadJson.mockClear();

    const packageIdentifier: PackageIdentifier = {
      uriType: "file",
      fileUri:
        "vscode-remote://wsl+Ubuntu/home/user/.continuous/agents/test.yaml",
    };

    await doLoadConfig({
      ide: mockIde,

      llmLogger: mockLlmLogger,
      profileId: "test-profile",
      overrideConfigYamlByPath: packageIdentifier.fileUri,

      packageIdentifier,
    });

    expect(mockLoadYaml).not.toHaveBeenCalled();
    expect(mockLoadJson).toHaveBeenCalled();
  });
});

describe("doLoadConfig retirement check", () => {
  it("passes every configured model to the check and shows each warning it returns", async () => {
    const sonnet = {
      providerName: "anthropic",
      model: "claude-sonnet-4-5-20250929",
      title: "Sonnet",
    };
    mockLoadJson.mockResolvedValueOnce({
      config: {
        ...stubConfig,
        modelsByRole: {
          ...stubConfig.modelsByRole,
          chat: [sonnet],
          edit: [sonnet],
        },
      },
      errors: [],
      configLoadInterrupted: false,
    });
    mockRetirementWarnings.mockReturnValueOnce(['Model "Sonnet": retires']);
    mockIde.showToast.mockClear();

    await doLoadConfig({
      ide: mockIde,
      llmLogger: mockLlmLogger,
      profileId: "test-profile",
      overrideConfigYamlByPath: "/nowhere/config.yaml",
      packageIdentifier: { uriType: "file", fileUri: "/nowhere/config.yaml" },
    });

    expect(mockRetirementWarnings).toHaveBeenLastCalledWith([
      {
        provider: "anthropic",
        model: "claude-sonnet-4-5-20250929",
        title: "Sonnet",
      },
      {
        provider: "anthropic",
        model: "claude-sonnet-4-5-20250929",
        title: "Sonnet",
      },
    ]);
    expect(mockIde.showToast).toHaveBeenCalledWith(
      "warning",
      'Model "Sonnet": retires',
    );
  });
});

describe("doLoadConfig and an MCP server inside its reconnect grace", () => {
  const load = async () =>
    (
      await doLoadConfig({
        ide: { ...mockIde, getWorkspaceDirs: async () => [] },
        llmLogger: mockLlmLogger,
        profileId: "test-profile",
        overrideConfigYamlByPath: "/nowhere/config.yaml",
        packageIdentifier: { uriType: "file", fileUri: "/nowhere/config.yaml" },
      })
    ).config!;

  // The manager's answer for a server: what the config reads (`connected`
  // for the whole grace, MCPConnection.offeredView) and its state of now
  const ghidra = (held: boolean) => ({
    id: "ghidra",
    name: "ghidra",
    type: "stdio",
    command: "ghidra-mcp",
    status: "connected",
    errors: [],
    infos: [],
    prompts: [],
    resources: [],
    resourceTemplates: [],
    isProtectedResource: false,
    tools: [
      {
        name: "decompile",
        description: "Decompile a function",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    client: {},
    ...(held ? { held: true } : {}),
  });
  const counts = {
    connects: 1,
    disconnects: 0,
    drops: 0,
    calls: 0,
    callsFailed: 0,
    callsTimedOut: 0,
    callsWaited: 0,
    callsNotSent: 0,
    totalCallMs: 0,
    toolListChanges: 0,
    toolListReloads: 0,
  };

  it("sends the same tools to the model while the server list says reconnecting", async () => {
    try {
      mcp.statuses = [ghidra(false)];
      mcp.shown = [
        {
          id: "ghidra",
          status: "connected",
          errors: [],
          infos: [],
          health: counts,
        },
      ];
      const connected = await load();
      expect(connected.tools.map((t) => t.originalFunctionName)).toEqual([
        "decompile",
      ]);
      expect(connected.mcpServerStatuses[0].status).toBe("connected");
      // What a call to it is approved against (mcpCallApprovals.ts)
      expect(connected.tools[0].mcpDefinition).toEqual(
        toolParts(ghidra(false).tools[0]),
      );

      mcp.statuses = [ghidra(true)];
      mcp.shown = [
        {
          id: "ghidra",
          status: "reconnecting",
          errors: [],
          infos: [],
          health: {
            ...counts,
            disconnects: 1,
            calls: 4,
            since: 1_000,
            lastDisconnectedAt: 1_000,
            toolsHeldUntil: 31_000,
          },
          statusSince: 1_000,
        },
      ];
      const during = await load();
      // Byte for byte what the model was sent before
      expect(JSON.stringify(during.tools)).toBe(
        JSON.stringify(connected.tools),
      );
      // And the server list is told the truth, with the counts
      expect(during.mcpServerStatuses[0].status).toBe("reconnecting");
      expect(during.mcpServerStatuses[0].health).toMatchObject({
        calls: 4,
        toolsHeldUntil: 31_000,
      });
      expect(during.mcpServerStatuses[0].tools).toHaveLength(1);
      // The same clock the card reads (health.since): the indicator's "down
      // for" comes from it, so the two cannot disagree
      expect(during.mcpServerStatuses[0].statusSince).toBe(1_000);
      expect(during.mcpServerStatuses[0].statusSince).toBe(
        during.mcpServerStatuses[0].health?.since,
      );
    } finally {
      mcp.statuses = [];
      mcp.shown = [];
    }
  });
});
