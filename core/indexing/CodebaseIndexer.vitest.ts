// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: CodebaseIndexer.vitest.ts
// © 2026 Schwarzemona All rights reserved.
/* lint is not useful for test classes */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "path";
import type { Mock, MockedFunction, MockInstance } from "vitest";
import { vi } from "vitest";

import { LLMError } from "../llm/index.js";
import { testConfigHandler, testIde } from "../test/fixtures.js";
import {
  addToTestDir,
  setUpTestDir,
  tearDownTestDir,
  TEST_DIR,
  TEST_DIR_PATH,
} from "../test/testDir.js";
import { getIndexSqlitePath } from "../util/paths.js";

import type { ConfigResult } from "@continuedev/config-yaml";
import CodebaseContextProvider from "../context/providers/CodebaseContextProvider.js";
import type { ContinueConfig } from "../index.js";
import { localPathToUri } from "../util/pathToUri.js";
import { CodebaseIndexer } from "./CodebaseIndexer.js";
import { getComputeDeleteAddRemove } from "./refreshIndex.js";
import { TestCodebaseIndex } from "./TestCodebaseIndex.js";
import type { CodebaseIndex } from "./types.js";
import { walkDir, walkDirCache } from "./walkDir.js";

vi.useFakeTimers();

const TEST_TS = `\
function main() {
  console.log("Hello, world!");
}

class Foo {
  constructor(public bar: string) {}
}
`;

const TEST_PY = `\
def main():
    print("Hello, world!")

class Foo:
    def __init__(self, bar: str):
        self.bar = bar
`;

const TEST_RS = `\
fn main() {
    println!("Hello, world!");
}

struct Foo {
    bar: String,
}
`;

class OtherTestCodebaseIndex implements CodebaseIndex {
  relativeExpectedTime = 0.1;
  artifactId = "__test2__";

  async *update(): AsyncGenerator<never, void, unknown> {
    yield* [];
  }
}

// A subclass of CodebaseIndexer that adds a new CodebaseIndex
class TestCodebaseIndexer extends CodebaseIndexer {
  protected async getIndexesToBuild(): Promise<CodebaseIndex[]> {
    return [new TestCodebaseIndex()];
  }

  // Add public methods to test private methods
  public testHasIndexingProvider() {
    return (this as any).hasIndexingContextProvider();
  }

  public async testHandleConfigUpdate(
    configResult: ConfigResult<ContinueConfig>,
  ) {
    return (this as any).handleConfigUpdate({ config: configResult.config });
  }
}

// Create a mock messenger type that doesn't require actual protocol imports
interface MockMessengerType {
  send: Mock;
  request: Mock;
  invoke: Mock;
  on: Mock;
  onError: Mock;
}

// These are more like integration tests, whereas we should separately test
// the individual CodebaseIndex classes
describe("CodebaseIndexer", () => {
  // Replace mockProgressReporter with mockMessenger
  const mockMessenger: MockMessengerType = {
    send: vi.fn(),
    request: vi.fn(async () => {
      // no-op: test stub の request は応答しない
    }),
    invoke: vi.fn(),
    on: vi.fn(),
    onError: vi.fn(),
  };

  let codebaseIndexer: TestCodebaseIndexer;
  let testIndex: TestCodebaseIndex;
  /**
   * init() は loadConfig() の結果で refreshCodebaseIndex を fire-and-forget
   * 発火する（testConfigHandler の既定 config は codebase ツールと embed
   * モデルを含むため索引条件を満たす）。実索引がテスト本体と併走すると
   * test_index への重複 INSERT や DB 競合を招くため、集成テストの間だけ
   * 無効化し、単体テスト側で復元する。
   */
  let initRefreshSpy: MockInstance;

  beforeAll(async () => {
    tearDownTestDir();
    setUpTestDir();

    execSync("git init", { cwd: TEST_DIR_PATH });
    execSync('git config user.email "test@example.com"', {
      cwd: TEST_DIR_PATH,
    });
    execSync('git config user.name "Test"', { cwd: TEST_DIR_PATH });

    codebaseIndexer = new TestCodebaseIndexer(
      testConfigHandler,
      testIde,
      mockMessenger,
      false,
    );
    // init 由来の索引を抑止するため、initPromise 待機前に差し替える
    initRefreshSpy = vi
      .spyOn(codebaseIndexer, "refreshCodebaseIndex")
      .mockImplementation(async () => {
        // no-op: init 由来の実索引を抑止する
      });
    await codebaseIndexer.initPromise;
    testIndex = new TestCodebaseIndex();
  });

  afterAll(async () => {
    tearDownTestDir();
  });

  afterEach(() => {
    walkDirCache.invalidate();
    vi.clearAllMocks();
  });

  async function refreshIndex() {
    const abortController = new AbortController();
    const abortSignal = abortController.signal;

    const updates = [];
    for await (const update of codebaseIndexer.refreshDirs(
      [TEST_DIR],
      abortSignal,
    )) {
      updates.push(update);
    }
    return updates;
  }

  async function getAllIndexedFiles() {
    const files = await testIndex.getIndexedFilesForTags(
      await testIde.getTags(testIndex.artifactId),
    );
    return files;
  }

  async function getIndexPlan() {
    const workspaceFiles = await walkDir(TEST_DIR, testIde);
    const [tag] = await testIde.getTags(testIndex.artifactId);
    const stats = await testIde.getFileStats(workspaceFiles);

    const [results] = await getComputeDeleteAddRemove(
      tag,
      { ...stats },
      (filepath) => testIde.readFile(filepath),
      undefined,
    );
    return results;
  }

  async function expectPlan(
    compute: number,
    addTag: number,
    removeTag: number,
    del: number,
  ) {
    const plan = await getIndexPlan();
    expect(plan.compute).toHaveLength(compute);
    expect(plan.addTag).toHaveLength(addTag);
    expect(plan.removeTag).toHaveLength(removeTag);
    expect(plan.del).toHaveLength(del);
    return plan;
  }

  describe("Sequential Integration Tests", () => {
    // These tests must run in sequence as they depend on each other
    test("should index test folder without problem", async () => {
      walkDirCache.invalidate();
      addToTestDir([
        ["test.ts", TEST_TS],
        ["py/main.py", TEST_PY],
      ]);

      await expectPlan(2, 0, 0, 0);

      const updates = await refreshIndex();
      expect(updates.length).toBeGreaterThan(0);
    });

    test("should have created index folder with all necessary files", async () => {
      const exists = await testIde.fileExists(
        localPathToUri(getIndexSqlitePath()),
      );
      expect(exists).toBe(true);
    });

    test("should have indexed all of the files", async () => {
      const indexed = await getAllIndexedFiles();
      expect(indexed.length).toBe(2);
      expect(indexed.some((file) => file.endsWith("test.ts"))).toBe(true);
      expect(indexed.some((file) => file.endsWith("main.py"))).toBe(true);
    });

    test("should successfuly re-index specific files", async () => {
      // Could add more specific tests for this but uses similar logic
      const before = await getAllIndexedFiles();
      await codebaseIndexer.refreshCodebaseIndexFiles(before);

      const after = await getAllIndexedFiles();
      expect(after.length).toBe(before.length);
    });

    test("should successfully re-index after adding a file", async () => {
      addToTestDir([["main.rs", TEST_RS]]);

      await expectPlan(1, 0, 0, 0);

      const updates = await refreshIndex();
      expect(updates.length).toBeGreaterThan(0);

      // Check that the new file was indexed
      const files = await getAllIndexedFiles();
      expect(files.length).toBe(3);
      expect(files.some((file) => file.endsWith("main.rs"))).toBe(true);
    });

    test("should successfully re-index after deleting a file", async () => {
      fs.rmSync(path.join(TEST_DIR_PATH, "main.rs"));

      await expectPlan(0, 0, 0, 1);

      const updates = await refreshIndex();
      expect(updates.length).toBeGreaterThan(0);

      // Check that the deleted file was removed from the index
      const files = await getAllIndexedFiles();
      expect(files.length).toBe(2);
      expect(files.every((file) => !file.endsWith("main.rs"))).toBe(true);
    });

    test("shouldn't index any files when nothing changed", async () => {
      await expectPlan(0, 0, 0, 0);
      const updates = await refreshIndex();
      expect(updates.length).toBeGreaterThan(0);
    });

    test("should create git repo for testing", async () => {
      // `cd <path> && git ...` は cmd.exe でドライブ跨ぎの移動ができず、
      // cwd が core のまま git が実行され、core/.git を誤作成する。
      // cwd オプションで明示的に移動するため、execSync の cwd を使う。
      execSync("git init -b main", { cwd: TEST_DIR_PATH });
      execSync("git add -A", { cwd: TEST_DIR_PATH });
      execSync('git commit -m "First commit"', { cwd: TEST_DIR_PATH });
    });

    test.skip("should only re-index the changed files when changing branches", async () => {
      execSync("git checkout -b test2", { cwd: TEST_DIR_PATH });
      // Rewriting the file
      addToTestDir([["test.ts", "// This is different"]]);

      // Should re-compute test.ts, but just re-tag the .py file
      await expectPlan(1, 1, 0, 0);

      execSync('git add -A && git commit -m "Change .ts file"', {
        cwd: TEST_DIR_PATH,
      });
    });

    test.skip("shouldn't re-index anything when changing back to original branch", async () => {
      execSync("git checkout main", { cwd: TEST_DIR_PATH });
      await expectPlan(0, 0, 0, 0);
    });
  });

  // Isolated unit tests for Core.ts methods
  describe("Core.ts Methods (Isolated Unit Tests)", () => {
    beforeAll(async () => {
      // 集成テスト用に無効化した refreshCodebaseIndex を復元する
      // （このグループは refreshCodebaseIndex 自体を検証するため）
      initRefreshSpy.mockRestore();
      // Clear database to ensure these tests don't interfere with sequential integration tests
      await testIndex.clearDatabase();
    });

    afterEach(async () => {
      // Clear after each test to ensure full isolation within this group
      await testIndex.clearDatabase();
    });

    // Simplified tests to focus on behavior, not implementation details
    test("should call messenger with progress updates when refreshing codebase index", async () => {
      vi.spyOn(codebaseIndexer as any, "refreshDirs").mockImplementation(
        async function* () {
          yield { status: "done", progress: 1, desc: "完了" };
        },
      );

      await codebaseIndexer.refreshCodebaseIndex([TEST_DIR]);

      expect(mockMessenger.request).toHaveBeenCalledWith(
        "indexProgress",
        expect.anything(),
      );
      expect(mockMessenger.send).toHaveBeenCalledWith("refreshSubmenuItems", {
        providers: "all",
      });
    });

    test("should call messenger with progress updates when refreshing specific files", async () => {
      vi.spyOn(codebaseIndexer as any, "refreshFiles").mockImplementation(
        async function* () {
          yield { status: "done", progress: 1, desc: "完了" };
        },
      );

      await codebaseIndexer.refreshCodebaseIndexFiles(["/test/file.ts"]);

      expect(mockMessenger.request).toHaveBeenCalledWith(
        "indexProgress",
        expect.anything(),
      );
      expect(mockMessenger.send).toHaveBeenCalledWith("refreshSubmenuItems", {
        providers: "all",
      });
    });

    test("should abort previous indexing when starting a new one", async () => {
      // Set up a situation where indexingCancellationController exists
      const mockAbort = vi.fn();
      const controller = { abort: mockAbort, signal: { aborted: false } };

      // Access the private property in a type-safe way for testing
      (codebaseIndexer as any).indexingCancellationController = controller;

      // Mock refreshDirs to return immediately
      vi.spyOn(codebaseIndexer as any, "refreshDirs").mockImplementation(
        async function* () {
          yield { status: "done", progress: 1, desc: "完了" };
        },
      );

      // Start indexing - this should call abort on the existing controller
      await codebaseIndexer.refreshCodebaseIndex([TEST_DIR]);

      // Verify abort was called
      expect(mockAbort).toHaveBeenCalled();
    });

    test("should handle errors properly during indexing", async () => {
      const testError = new Error("Test indexing error");

      // Mock console.log to avoid printing errors
      const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {
        // no-op: console.log の出力を抑止する（内容は検証しない）
      });

      // Mock refreshDirs to throw an error
      vi.spyOn(codebaseIndexer as any, "refreshDirs").mockImplementation(() => {
        throw testError;
      });

      // We don't need to mock AbortController because we're mocking the entire refreshDirs call
      await codebaseIndexer.refreshCodebaseIndex([TEST_DIR]);

      // Use the first argument only for the assertion since the second argument doesn't match exactly
      // getErrorMessage は Error から message を取り出すため、接頭辞 "Error: " は
      // 付かない（restrict-template-expressions 対応で getErrorMessage へ統一）。
      expect(consoleLogSpy).toHaveBeenCalledWith(
        `Failed refreshing codebase index directories: ${testError.message}`,
      );
      expect(mockMessenger.request).toHaveBeenCalledWith(
        "indexProgress",
        expect.objectContaining({
          status: "failed",
        }),
      );

      consoleLogSpy.mockRestore();
    });

    test("should handle LLMError specially during indexing", async () => {
      // Create a mock LLM
      const mockLlm: any = {
        providerName: "test-provider",
        model: "test-model",
      };

      // Create a real LLMError
      const llmError = new LLMError("テストLLMエラー", mockLlm);

      // Mock console.log to avoid printing errors
      vi.spyOn(console, "log").mockImplementation(() => {
        // no-op: console.log の出力を抑止する（内容は検証しない）
      });

      // Mock refreshDirs to throw an LLMError
      vi.spyOn(codebaseIndexer as any, "refreshDirs").mockImplementation(() => {
        throw llmError;
      });

      // We don't need to mock AbortController because we're mocking the entire refreshDirs call
      await codebaseIndexer.refreshCodebaseIndex([TEST_DIR]);

      expect(mockMessenger.request).toHaveBeenCalledWith(
        "reportError",
        llmError,
      );
      expect(mockMessenger.request).toHaveBeenCalledWith(
        "indexProgress",
        expect.objectContaining({
          status: "failed",
          desc: "テストLLMエラー",
        }),
      );
    });

    test("should provide access to current indexing state", async () => {
      const testState = {
        progress: 0.5,
        status: "indexing" as const,
        desc: "テスト状態",
      };

      // Mock refreshDirs to set a specific state
      vi.spyOn(codebaseIndexer as any, "refreshDirs").mockImplementation(
        async function* () {
          yield testState;
        },
      );

      // We don't need to mock AbortController because we're mocking the entire refreshDirs call
      await codebaseIndexer.refreshCodebaseIndex([TEST_DIR]);

      // Check that the state was updated
      expect(codebaseIndexer.currentIndexingState).toEqual(testState);
    });
  });

  // Isolated unit tests for configuration handling
  describe("Configuration Handling (Isolated Unit Tests)", () => {
    beforeAll(async () => {
      // Clear database to ensure these tests don't interfere with other tests
      await testIndex.clearDatabase();
    });

    afterEach(async () => {
      // Clear after each test to ensure full isolation within this group
      await testIndex.clearDatabase();
    });
    let testIndexer: TestCodebaseIndexer;
    let mockRefreshCodebaseIndex: MockedFunction<any>;
    let mockGetWorkspaceDirs: MockedFunction<any>;

    beforeEach(async () => {
      testIndexer = new TestCodebaseIndexer(
        testConfigHandler,
        testIde,
        mockMessenger,
        false,
      );

      // Mock the refreshCodebaseIndex method to avoid actual indexing
      mockRefreshCodebaseIndex = vi
        .spyOn(testIndexer, "refreshCodebaseIndex")
        .mockImplementation(async () => {
          // no-op: 実 indexing を実行しない test stub
        });

      // Mock getWorkspaceDirs to return test directories
      mockGetWorkspaceDirs = vi
        .spyOn(testIde, "getWorkspaceDirs")
        .mockResolvedValue(["/test/workspace"]);

      // init() 由来の handleConfigUpdate は spy 設定後へ到達して
      // refreshCodebaseIndex / getWorkspaceDirs を呼ぶ。initPromise を待って
      // から回数をクリアし、テスト本体の呼び出しだけを計測する。
      await testIndexer.initPromise;
      vi.clearAllMocks();
    });

    afterEach(() => {
      vi.clearAllMocks();
    });

    describe("hasIndexingProvider", () => {
      test("should return true when codebase context provider is present", () => {
        // Set up config with codebase context provider
        (testIndexer as any).config = {
          contextProviders: [new CodebaseContextProvider({})],
        };

        const result = testIndexer.testHasIndexingProvider();
        expect(result).toBe(true);
      });

      test("should return false when no context providers are configured", () => {
        (testIndexer as any).config = {
          contextProviders: undefined,
        };

        const result = testIndexer.testHasIndexingProvider();
        expect(result).toBe(false);
      });

      test("should return false when context providers exist but no codebase provider", () => {
        (testIndexer as any).config = {
          contextProviders: [
            {
              description: {
                title: "SomeOtherProvider",
              },
            },
          ],
        };

        const result = testIndexer.testHasIndexingProvider();
        expect(result).toBe(false);
      });

      test("should return false when context providers is empty array", () => {
        (testIndexer as any).config = {
          contextProviders: [],
        };

        const result = testIndexer.testHasIndexingProvider();
        expect(result).toBe(false);
      });

      test("should return true when codebase tool is present", () => {
        (testIndexer as any).config = {
          contextProviders: [],
          tools: [
            {
              function: {
                name: "codebase",
              },
            },
          ],
        };

        const result = testIndexer.testHasIndexingProvider();
        expect(result).toBe(true);
      });
    });

    describe("handleConfigUpdate", () => {
      test("should return early when newConfig is null", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: null as any,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(0);
        expect(mockGetWorkspaceDirs).toHaveBeenCalledTimes(0);
      });

      test("should return early when newConfig is undefined", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: undefined,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(0);
        expect(mockGetWorkspaceDirs).toHaveBeenCalledTimes(0);
      });

      test("should return early when no codebase context provider is present", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: {
            contextProviders: [
              {
                description: {
                  title: "SomeOtherProvider",
                },
              },
            ],
            selectedModelByRole: {
              embed: {
                model: "test-model",
                provider: "test-provider",
              },
            },
          } as unknown as ContinueConfig,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(0);
        expect(mockGetWorkspaceDirs).toHaveBeenCalledTimes(0);
      });

      test("should call refreshCodebaseIndex when codebase tool is present", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: {
            contextProviders: [],
            tools: [
              {
                function: {
                  name: "codebase",
                },
              },
            ],
            selectedModelByRole: {
              embed: {
                model: "test-model",
                provider: "test-provider",
              },
            },
          } as unknown as ContinueConfig,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockGetWorkspaceDirs).toHaveBeenCalledTimes(1);
        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(1);
      });

      test("should return early when no embed model is configured", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: {
            contextProviders: [new CodebaseContextProvider({})],
            selectedModelByRole: {
              embed: undefined,
            },
          } as unknown as ContinueConfig,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(0);
        expect(mockGetWorkspaceDirs).toHaveBeenCalledTimes(0);
      });

      test("should call refreshCodebaseIndex when all conditions are met", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: {
            contextProviders: [new CodebaseContextProvider({})],
            selectedModelByRole: {
              embed: {
                model: "test-model",
                provider: "test-provider",
              },
            },
          } as unknown as ContinueConfig,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockGetWorkspaceDirs).toHaveBeenCalledTimes(1);
        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(1);
        expect(mockRefreshCodebaseIndex).toHaveBeenCalledWith([
          "/test/workspace",
        ]);
      });

      test("should set config property before checking conditions", async () => {
        const testConfig = {
          contextProviders: [new CodebaseContextProvider({})],
          selectedModelByRole: {
            embed: {
              model: "test-model",
              provider: "test-provider",
            },
          },
        } as unknown as ContinueConfig;

        const configResult: ConfigResult<ContinueConfig> = {
          config: testConfig,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        // Verify that the config was set
        expect((testIndexer as any).config).toBe(testConfig);
        // These get called once on init, and we want them to get called again
        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(1);
      });

      test("should handle multiple context providers correctly", async () => {
        const configResult: ConfigResult<ContinueConfig> = {
          config: {
            contextProviders: [
              {
                description: {
                  title: "SomeOtherProvider",
                },
              },
              new CodebaseContextProvider({}),
              {
                description: {
                  title: "AnotherProvider",
                },
              },
            ],
            selectedModelByRole: {
              embed: {
                model: "test-model",
                provider: "test-provider",
              },
            },
          } as unknown as ContinueConfig,
          errors: [],
          configLoadInterrupted: false,
        };

        await testIndexer.testHandleConfigUpdate(configResult);

        expect(mockRefreshCodebaseIndex).toHaveBeenCalledTimes(1);
        expect(mockRefreshCodebaseIndex).toHaveBeenCalledWith([
          "/test/workspace",
        ]);
      });
    });

    describe("getIndexesToBuild", () => {
      let indexer: CodebaseIndexer;
      let mockConfig: any;
      let mockEmbeddingsModel: any;
      let mockIdeSettings: any;

      beforeEach(async () => {
        indexer = new CodebaseIndexer(
          testConfigHandler,
          testIde,
          mockMessenger,
          false,
        );
        // init 由来の索引を抑止する（getIndexesToBuild は直接呼ぶため
        // このグループの検証内容には影響しない）
        vi.spyOn(indexer, "refreshCodebaseIndex").mockImplementation(
          async () => {
            // no-op: init 由来の実索引を抑止する
          },
        );

        mockEmbeddingsModel = {
          maxEmbeddingChunkSize: 1000,
          model: "test-model",
          provider: "test-provider",
        };

        mockIdeSettings = {
          remoteConfigServerUrl: "http://test.com",
          userToken: "test-token",
        };

        mockConfig = {
          selectedModelByRole: {
            embed: mockEmbeddingsModel,
          },
          contextProviders: [],
        };

        vi.spyOn(testIde, "getIdeSettings").mockResolvedValue(mockIdeSettings);
      });

      afterEach(() => {
        vi.clearAllMocks();
      });

      test("should create specific indexTypes for the requested context providers", async () => {
        mockConfig.contextProviders = [
          {
            description: {
              dependsOnIndexing: ["chunk", "codeSnippets"],
            },
          },
        ];

        vi.spyOn(testConfigHandler, "loadConfig").mockResolvedValue({
          config: mockConfig,
          errors: [],
          configLoadInterrupted: false,
        });

        const indexes = (await (
          indexer as any
        ).getIndexesToBuild()) as CodebaseIndex[];

        expect(indexes).toHaveLength(2);
        expect(indexes[0].artifactId).toBe("chunks");
        expect(indexes[1].artifactId).toBe("codeSnippets");
      });

      test("should handle duplicate contexts", async () => {
        mockConfig.contextProviders = [
          {
            description: {
              dependsOnIndexing: ["codeSnippets"],
            },
          },
          {
            description: {
              dependsOnIndexing: ["codeSnippets"],
            },
          },
        ];

        vi.spyOn(testConfigHandler, "loadConfig").mockResolvedValue({
          config: mockConfig,
          errors: [],
          configLoadInterrupted: false,
        });

        const indexes = await (indexer as any).getIndexesToBuild();

        expect(indexes).toHaveLength(1);
        expect(indexes[0].artifactId).toBe("codeSnippets");
      });
    });
  });

  describe("wasAnyOneIndexAdded", () => {
    let testIndexer: TestCodebaseIndexer;
    let mockGetIndexesToBuild: MockedFunction<any>;

    beforeEach(() => {
      testIndexer = new TestCodebaseIndexer(
        testConfigHandler,
        testIde,
        mockMessenger,
        false,
      );

      // Mock getIndexesToBuild to control what indexes should be built
      mockGetIndexesToBuild = vi
        .spyOn(testIndexer as any, "getIndexesToBuild")
        .mockResolvedValue([]);

      vi.spyOn(testIndexer, "refreshCodebaseIndex").mockImplementation(
        async () => {
          // no-op: 実 indexing を実行しない test stub
        },
      );
    });

    afterEach(() => {
      vi.clearAllMocks();
    });

    test("should return true when indexes to build differ from built indexes", async () => {
      const mockIndex1 = new TestCodebaseIndex();
      const mockIndex2 = new OtherTestCodebaseIndex();
      mockGetIndexesToBuild.mockResolvedValue([mockIndex1]);
      (testIndexer as any).builtIndexes = [mockIndex2];

      const result = await testIndexer.wasAnyOneIndexAdded();
      expect(result).toBe(true);
    });

    test("should return true when there are more indexes to build than built indexes", async () => {
      const mockIndex1 = new TestCodebaseIndex();
      const mockIndex2 = new OtherTestCodebaseIndex();
      mockGetIndexesToBuild.mockResolvedValue([mockIndex1, mockIndex2]);
      (testIndexer as any).builtIndexes = [mockIndex1];

      const result = await testIndexer.wasAnyOneIndexAdded();
      expect(result).toBe(true);
    });

    test("should return false when there are fewer indexes to build than built indexes", async () => {
      const mockIndex1 = new TestCodebaseIndex();
      const mockIndex2 = new OtherTestCodebaseIndex();
      mockGetIndexesToBuild.mockResolvedValue([mockIndex1]);
      (testIndexer as any).builtIndexes = [mockIndex1, mockIndex2];

      const result = await testIndexer.wasAnyOneIndexAdded();
      expect(result).toBe(false);
    });
  });
});
