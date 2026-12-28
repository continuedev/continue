---
name: FORK_CHANGES
copyright: © 2026 Schwarzemona All rights reserved.
---

# このフォークで変更したファイル一覧 / Fork Change Notices

本リポジトリは [continuedev/continue](https://github.com/continuedev/continue) のフォーク
（**Continue非公式日本語版** / publisher: Schwarzemona）です。

Upstream is licensed under the Apache License 2.0; this document is the notice
required by section 4(b) of that license ("You must cause any modified files to
carry prominent notices stating that You changed the files").

上流ライセンスは Apache License 2.0 で、本ファイルは第4条(b) が要求する「変更した旨の通知」に
該当します。あわせて、コメントを記述できるソースファイルの先頭に1行の通知マーカーを挿入しています。

## 通知マーカー

```text
// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
```

- 通知マーカーは**上流に対して変更したファイル**へ付与します。フォークが新規作成したファイルには上流に対応する
  ファイルが存在しないため、マーカーを付けず、下記の一覧による通知のみとします。
- `.css` ファイルでは `/* ... */` 形式で同じ文言を付与しています。
- shebang（`#!`）があるファイルでは shebang 行の直後に挿入しています。
- 第三者コード（`core/vendor/**`）とビルド生成物にはマーカーを付与せず、下記の一覧で通知しています。
- JSON / TOML / Markdown / ロックファイル / スナップショット / バイナリは構文上の理由でマーカーを
  置けないため、一覧による通知で代替しています。

## 上流の基準コミット

差分の基準点は `git merge-base HEAD origin/main` で自動解決されます。本リポジトリは上流
continuedev/continue を `main` ブランチへミラーし、作業ブランチがそれをマージしているため、
その共通祖先が「本フォークが取り込んでいる最新の上流状態」になります。

特定のリビジョンを基準点にしたい場合は `--base=<ref>` で指定してください。

## 変更の大枠

一覧を読むにあたって、比重の大きい変更を先に記します。

- 日本語へのローカライズ（GUI・拡張機能・CLI）
- **上流の `docs/`（ドキュメントサイト）を削除**し、ドキュメントは上流サイトを参照する形
- **拡張機能は VS Code のみをサポート**し、JetBrains 側および上流専用の CI ワークフロー・リポジトリ内設定
  （`.continue/agents`、`.continue/checks`、`.continue/rules`、`.claude/skills` など）を削除
- テレメトリ機能の削除（使用状況データ収集の無効化）
- 推論（reasoning）設定の既定有効化とモデル別の変換
- Markdown レンダリング（インライン数式・GFM テーブル）の修正
- セッションタイトル生成の改善、自動要約・自動コンパクションの追加
- 索引・検索用タスク固有埋め込みプレフィックスのサポート
- 独自ツールの追加、`run_terminal_command` の承認簡素化と PowerShell 7 化

## ベンダーコードへの変更

`core/vendor/**` は第三者コードであるためマーカーを付けていませんが、以下を変更しています
（変更点の所在は上記一覧に含まれます）。

```text
core/vendor/modules/@huggingface/transformers/src/backends/onnx-node.js
core/vendor/modules/@huggingface/transformers/src/utils/dtypes.js
core/vendor/package-lock.json
core/vendor/package.json
```

## 第三者帰属 / Third-party attribution

- Continue Dev, Inc.（上流プロジェクト）— Apache License 2.0。`LICENSE` を保持しています。
- Inter フォント — SIL Open Font License 1.1。`gui/public/fonts/Inter/LICENSE.txt` を保持しています。
- `@huggingface/transformers`（ベンダー）— Apache License 2.0。`core/vendor/modules/@huggingface/transformers/LICENSE` を保持しています。
- `@huggingface/tokenizers`（ベンダー）— Apache License 2.0。`core/vendor/modules/@huggingface/tokenizers/LICENSE` を保持しています。

## 再生成方法

上流をマージした後は、一覧とマーカーを再生成してください。一覧は下記の生成マーカーより下へ
書き出され、毎回置き換えられます。

```powershell
node scripts/fork-notice.mjs --dry-run      # 適用対象の確認
node scripts/fork-notice.mjs                # ソースファイルへのマーカー挿入（冪等）
node scripts/fork-notice.mjs --write-md     # 本ファイルの生成部を更新
node scripts/fork-notice.mjs --check        # CI での整合性チェック
node scripts/fork-notice.mjs --revert       # マーカーを全て除去（基準点変更時の再適用前）
node scripts/fork-notice.mjs --base=<ref>   # 基準点を変えて実行
```

<!-- fork-notice:generated -->

基準点: `5522c6f44ca0ac3528b37244818fbfa39b5af470`（`origin/main` との共通祖先）

この下は `node scripts/fork-notice.mjs --write-md` が生成します。手で編集しないでください。

## 変更したファイル

```text
.github/actions/build-vscode-extension/action.yml
.github/actions/run-vscode-e2e-test/action.yml
.github/actions/setup-component/action.yml
.github/actions/setup-packages/action.yml
.github/dependabot.yml
.github/ISSUE_TEMPLATE/bug_report.yml
.github/ISSUE_TEMPLATE/config.yml
.github/workflows/main.yaml
.gitignore
.husky/pre-commit
.node-version
.nvmrc
.prettierignore
.vscode/extensions.json
.vscode/launch.json
.vscode/settings.json
.vscode/tasks.json
CODE_OF_CONDUCT.md
CONTRIBUTING.md
core/autocomplete/classification/shouldCompleteMultiline.ts
core/autocomplete/CompletionProvider.ts
core/autocomplete/constants/AutocompleteLanguageInfo.ts
core/autocomplete/context/ContextRetrievalService.ts
core/autocomplete/context/ImportDefinitionsService.ts
core/autocomplete/context/ranking/index.ts
core/autocomplete/context/root-path-context/RootPathContextService.ts
core/autocomplete/context/root-path-context/test/testUtils.ts
core/autocomplete/context/static-context/StaticContextService.ts
core/autocomplete/context/static-context/tree-sitter-utils.ts
core/autocomplete/context/static-context/types.ts
core/autocomplete/filtering/BracketMatchingService.ts
core/autocomplete/filtering/streamTransforms/charStream.ts
core/autocomplete/filtering/streamTransforms/filterCodeBlock.ts
core/autocomplete/filtering/streamTransforms/filterCodeBlock.vitest.ts
core/autocomplete/filtering/streamTransforms/lineStream.ts
core/autocomplete/filtering/streamTransforms/lineStream.vitest.ts
core/autocomplete/filtering/streamTransforms/StreamTransformPipeline.ts
core/autocomplete/filtering/test/filter.vitest.ts
core/autocomplete/filtering/test/testCases.ts
core/autocomplete/filtering/test/util.ts
core/autocomplete/generation/CompletionStreamer.ts
core/autocomplete/generation/GeneratorReuseManager.ts
core/autocomplete/generation/GeneratorReuseManager.vitest.ts
core/autocomplete/generation/ListenableGenerator.ts
core/autocomplete/generation/ListenableGenerator.vitest.ts
core/autocomplete/generation/utils.ts
core/autocomplete/postprocessing/index.ts
core/autocomplete/prefiltering/index.ts
core/autocomplete/snippets/getAllSnippets.ts
core/autocomplete/snippets/gitDiffCache.ts
core/autocomplete/snippets/gitDiffCache.vitest.ts
core/autocomplete/templating/__tests__/formatOpenedFilesContext.vitest.ts
core/autocomplete/templating/__tests__/renderPrompt.vitest.ts
core/autocomplete/templating/AutocompleteTemplate.ts
core/autocomplete/templating/constructPrefixSuffix.ts
core/autocomplete/templating/filtering.ts
core/autocomplete/templating/formatOpenedFilesContext.ts
core/autocomplete/templating/formatting.ts
core/autocomplete/templating/getStopTokens.ts
core/autocomplete/templating/index.ts
core/autocomplete/templating/validation.ts
core/autocomplete/types.ts
core/autocomplete/util/ast.ts
core/autocomplete/util/AutocompleteLoggingService.ts
core/autocomplete/util/AutocompleteLruCache.ts
core/autocomplete/util/HelperVars.ts
core/autocomplete/util/types.ts
core/codeRenderer/CodeRenderer.ts
core/commands/slash/built-in-legacy/cmd.ts
core/commands/slash/built-in-legacy/commit.ts
core/commands/slash/built-in-legacy/http.ts
core/commands/slash/built-in-legacy/index.ts
core/commands/slash/built-in-legacy/onboard.ts
core/commands/slash/built-in-legacy/review.ts
core/commands/slash/built-in-legacy/share.ts
core/commands/slash/customSlashCommand.ts
core/commands/slash/mcpSlashCommand.ts
core/commands/slash/promptBlockSlashCommand.ts
core/commands/slash/promptFileSlashCommand.ts
core/commands/slash/ruleBlockSlashCommand.ts
core/commands/slash/ruleBlockSlashCommand.vitest.ts
core/commands/util.ts
core/commands/util.vitest.ts
core/config/ConfigHandler.ts
core/config/ConfigHandler.vitest.ts
core/config/createNewAssistantFile.ts
core/config/default.ts
core/config/getWorkspaceContinueRuleDotFiles.ts
core/config/json/loadRcConfigs.ts
core/config/load.ts
core/config/loadContextProviders.ts
core/config/loadContextProviders.vitest.ts
core/config/loadLocalAssistants.ts
core/config/loadLocalAssistants.vitest.ts
core/config/markdown/loadCodebaseRules.ts
core/config/markdown/loadCodebaseRules.vitest.ts
core/config/markdown/loadMarkdownRules.ts
core/config/markdown/loadMarkdownSkills.ts
core/config/markdown/ruleCollocationApplication.vitest.ts
core/config/markdown/utils.ts
core/config/markdown/utils.vitest.ts
core/config/migrateSharedConfig.ts
core/config/onboarding.ts
core/config/profile/doLoadConfig.ts
core/config/profile/doLoadConfig.vitest.ts
core/config/profile/IProfileLoader.ts
core/config/profile/LocalProfileLoader.ts
core/config/profile/LocalProfileLoader.vitest.ts
core/config/ProfileLifecycleManager.ts
core/config/selectedModels.ts
core/config/sharedConfig.ts
core/config/types.ts
core/config/util.ts
core/config/util.vitest.ts
core/config/validation.ts
core/config/workspace/workspaceBlocks.ts
core/config/workspace/workspaceBlocks.vitest.ts
core/config/yaml/default.ts
core/config/yaml/loadLocalYamlBlocks.ts
core/config/yaml/loadYaml.ts
core/config/yaml/loadYaml.vitest.ts
core/config/yaml/LocalPlatformClient.ts
core/config/yaml/LocalPlatformClient.vitest.ts
core/config/yaml/models.ts
core/config/yaml/models.vitest.ts
core/config/yaml/yamlToContinueConfig.ts
core/context/index.ts
core/context/mcp/json/loadJsonMcpConfigs.ts
core/context/mcp/MCPConnection.ts
core/context/mcp/MCPConnection.vitest.ts
core/context/mcp/MCPManagerSingleton.ts
core/context/mcp/MCPManagerSingleton.vitest.ts
core/context/mcp/MCPOauth.ts
core/context/mcp/MCPOauth.vitest.ts
core/context/providers/_context-providers.vitest.ts
core/context/providers/ClipboardContextProvider.ts
core/context/providers/CodebaseContextProvider.ts
core/context/providers/CodeContextProvider.ts
core/context/providers/CurrentFileContextProvider.ts
core/context/providers/CustomContextProvider.ts
core/context/providers/DatabaseContextProvider.ts
core/context/providers/DebugLocalsProvider.ts
core/context/providers/DiffContextProvider.ts
core/context/providers/DiscordContextProvider.ts
core/context/providers/DocsContextProvider.ts
core/context/providers/FileContextProvider.ts
core/context/providers/FileTreeContextProvider.ts
core/context/providers/FolderContextProvider.ts
core/context/providers/GitCommitContextProvider.ts
core/context/providers/GitHubIssuesContextProvider.ts
core/context/providers/GitLabMergeRequestContextProvider.ts
core/context/providers/GoogleContextProvider.ts
core/context/providers/GreptileContextProvider.ts
core/context/providers/HttpContextProvider.ts
core/context/providers/index.ts
core/context/providers/JiraIssuesContextProvider/index.ts
core/context/providers/JiraIssuesContextProvider/JiraClient.ts
core/context/providers/MCPContextProvider.ts
core/context/providers/OpenFilesContextProvider.ts
core/context/providers/OSContextProvider.ts
core/context/providers/PostgresContextProvider.ts
core/context/providers/ProblemsContextProvider.ts
core/context/providers/RepoMapContextProvider.ts
core/context/providers/RulesContextProvider.ts
core/context/providers/SearchContextProvider.ts
core/context/providers/TerminalContextProvider.ts
core/context/providers/URLContextProvider.ts
core/context/providers/utils.ts
core/context/providers/WebContextProvider.ts
core/context/retrieval/pipelines/BaseRetrievalPipeline.ts
core/context/retrieval/pipelines/NoRerankerRetrievalPipeline.ts
core/context/retrieval/pipelines/RerankerRetrievalPipeline.ts
core/context/retrieval/retrieval.ts
core/context/retrieval/util.ts
core/context/retrieval/utils.vitest.ts
core/continueServer/interface.ts
core/continueServer/stubs/client.ts
core/core.ts
core/data/devdataSqlite.ts
core/diff/myers.ts
core/diff/streamDiff.ts
core/diff/streamDiff.vitest.ts
core/diff/util.ts
core/diff/util.vitest.ts
core/edit/applyAbortManager.ts
core/edit/lazy/applyCodeBlock.ts
core/edit/lazy/deterministic.ts
core/edit/lazy/findInAst.ts
core/edit/lazy/prompts.ts
core/edit/lazy/replace.ts
core/edit/lazy/streamLazyApply.ts
core/edit/lazy/unifiedDiffApply.ts
core/edit/recursiveStream.ts
core/edit/searchAndReplace/findAndReplaceUtils.ts
core/edit/searchAndReplace/findAndReplaceUtils.vitest.ts
core/edit/searchAndReplace/findSearchMatch.ts
core/edit/searchAndReplace/findSearchMatch.vitest.ts
core/edit/searchAndReplace/multiEdit.vitest.ts
core/edit/searchAndReplace/multiEditValidation.ts
core/edit/searchAndReplace/performReplace.ts
core/edit/searchAndReplace/validateArgs.ts
core/edit/streamDiffLines.ts
core/index.d.ts
core/indexing/chunk/basic.ts
core/indexing/chunk/chunk.ts
core/indexing/chunk/ChunkCodebaseIndex.ts
core/indexing/chunk/code.ts
core/indexing/chunk/markdown.ts
core/indexing/CodebaseIndexer.ts
core/indexing/CodeSnippetsIndex.ts
core/indexing/continueignore.ts
core/indexing/docs/article.ts
core/indexing/docs/crawlers/CheerioCrawler.ts
core/indexing/docs/crawlers/ChromiumCrawler.ts
core/indexing/docs/crawlers/DocsCrawler.ts
core/indexing/docs/crawlers/GitHubCrawler.ts
core/indexing/docs/DocsService.ts
core/indexing/docs/migrations.ts
core/indexing/ignore.ts
core/indexing/ignore.vitest.ts
core/indexing/LanceDbIndex.test.skip.ts
core/indexing/LanceDbIndex.ts
core/indexing/README.md
core/indexing/refreshIndex.ts
core/indexing/test/indexing.ts
core/indexing/TestCodebaseIndex.ts
core/indexing/types.ts
core/indexing/utils.ts
core/indexing/walkDir.ts
core/llm/asyncEncoder.ts
core/llm/autodetect.ts
core/llm/autodetect.vitest.ts
core/llm/countTokens.ts
core/llm/defaultSystemMessages.ts
core/llm/fetchModels.ts
core/llm/index.ts
core/llm/llm-pre-fetch.vitest.ts
core/llm/llms/Anthropic.ts
core/llm/llms/Anthropic.vitest.ts
core/llm/llms/CustomLLM.ts
core/llm/llms/gemini-types.ts
core/llm/llms/Gemini.ts
core/llm/llms/index.ts
core/llm/llms/LlamaCpp.ts
core/llm/llms/llm.ts
core/llm/llms/llmTestHarness.ts
core/llm/llms/Mock.ts
core/llm/llms/OpenAI.ts
core/llm/llms/OpenAI.vitest.ts
core/llm/llms/Test.ts
core/llm/llms/TransformersJsEmbeddingsProvider.ts
core/llm/logFormatter.ts
core/llm/logger.ts
core/llm/messages.ts
core/llm/openaiTypeConverters.ts
core/llm/rules/alwaysApply.vitest.ts
core/llm/rules/alwaysApplyRules.vitest.ts
core/llm/rules/fileProtocolMatching.vitest.ts
core/llm/rules/getSystemMessageWithRules.ts
core/llm/rules/getSystemMessageWithRules.vitest.ts
core/llm/rules/implicitGlobalRules.vitest.ts
core/llm/rules/nestedDirectoryRules.vitest.ts
core/llm/rules/ruleColocation.vitest.ts
core/llm/rules/rules-utils.ts
core/llm/rules/types.ts
core/llm/streamChat.ts
core/llm/templates/chat.ts
core/llm/templates/edit/gpt.ts
core/llm/toolSupport.ts
core/nextEdit/constants.ts
core/nextEdit/context/aggregateEdits.ts
core/nextEdit/context/autocompleteContextFetching.ts
core/nextEdit/context/diffFormatting.ts
core/nextEdit/context/diffFormatting.vitest.ts
core/nextEdit/context/processNextEditData.ts
core/nextEdit/context/processSmallEdit.ts
core/nextEdit/diff/diff.ts
core/nextEdit/DocumentHistoryTracker.ts
core/nextEdit/DocumentHistoryTracker.vitest.ts
core/nextEdit/NextEditEditableRegionCalculator.ts
core/nextEdit/NextEditLoggingService.ts
core/nextEdit/NextEditPrefetchQueue.ts
core/nextEdit/NextEditProvider.ts
core/nextEdit/NextEditProviderFactory.ts
core/nextEdit/providers/BaseNextEditProvider.ts
core/nextEdit/providers/InstinctNextEditProvider.ts
core/nextEdit/providers/MercuryCoderNextEditProvider.ts
core/nextEdit/README.md
core/nextEdit/templating/instinct.ts
core/nextEdit/templating/instinct.vitest.ts
core/nextEdit/templating/mercuryCoderNextEdit.ts
core/nextEdit/templating/mercuryCoderNextEdit.vitest.ts
core/nextEdit/templating/NextEditPromptEngine.ts
core/nextEdit/templating/NextEditPromptEngine.vitest.ts
core/nextEdit/templating/utils.ts
core/nextEdit/templating/utils.vitest.ts
core/nextEdit/types.ts
core/nextEdit/utils.ts
core/nextEdit/utils.vitest.ts
core/package-lock.json
core/package.json
core/promptFiles/createNewPromptFile.ts
core/promptFiles/getPromptFiles.ts
core/promptFiles/index.ts
core/promptFiles/initPrompt.ts
core/protocol/core.ts
core/protocol/coreWebview.ts
core/protocol/ide.ts
core/protocol/ideCore.ts
core/protocol/ideWebview.ts
core/protocol/index.ts
core/protocol/messenger/index.ts
core/protocol/messenger/reverseMessageIde.ts
core/protocol/passThrough.ts
core/protocol/util.ts
core/protocol/webview.ts
core/test/testDir.ts
core/test/vitest.setup.ts
core/tools/applyToolOverrides.ts
core/tools/applyToolOverrides.vitest.ts
core/tools/builtIn.ts
core/tools/callTool.ts
core/tools/constants.ts
core/tools/definitions/codebaseTool.ts
core/tools/definitions/createNewFile.ts
core/tools/definitions/createRuleBlock.ts
core/tools/definitions/editFile.ts
core/tools/definitions/fetchUrlContent.ts
core/tools/definitions/globSearch.ts
core/tools/definitions/grepSearch.ts
core/tools/definitions/index.ts
core/tools/definitions/ls.ts
core/tools/definitions/multiEdit.ts
core/tools/definitions/readCurrentlyOpenFile.ts
core/tools/definitions/readFile.ts
core/tools/definitions/readFileRange.ts
core/tools/definitions/readSkill.ts
core/tools/definitions/requestRule.ts
core/tools/definitions/runTerminalCommand.ts
core/tools/definitions/searchWeb.ts
core/tools/definitions/singleFindAndReplace.ts
core/tools/implementations/codebaseTool.ts
core/tools/implementations/createNewFile.ts
core/tools/implementations/createRuleBlock.ts
core/tools/implementations/fetchUrlContent.ts
core/tools/implementations/fetchUrlContent.vitest.ts
core/tools/implementations/globSearch.ts
core/tools/implementations/grepSearch.ts
core/tools/implementations/index.ts
core/tools/implementations/lsTool.ts
core/tools/implementations/lsTool.vitest.ts
core/tools/implementations/readCurrentlyOpenFile.ts
core/tools/implementations/readFile.ts
core/tools/implementations/readFileLimit.ts
core/tools/implementations/readFileRange.integration.vitest.ts
core/tools/implementations/readFileRange.ts
core/tools/implementations/readFileRange.vitest.ts
core/tools/implementations/readSkill.ts
core/tools/implementations/requestRule.ts
core/tools/implementations/resolveWorkingDirectory.vitest.ts
core/tools/implementations/runTerminalCommand.timeout.vitest.ts
core/tools/implementations/runTerminalCommand.ts
core/tools/implementations/runTerminalCommand.vitest.ts
core/tools/implementations/searchWeb.ts
core/tools/implementations/searchWeb.vitest.ts
core/tools/index.ts
core/tools/mcpToolName.ts
core/tools/mcpToolName.vitest.ts
core/tools/parseArgs.ts
core/tools/parseArgs.vitest.ts
core/tools/policies/fileAccess.ts
core/tools/searchWebGating.vitest.ts
core/tools/systemMessageTools/buildToolsSystemMessage.ts
core/tools/systemMessageTools/convertSystemTools.ts
core/tools/systemMessageTools/detectToolCallStart.ts
core/tools/systemMessageTools/interceptSystemToolCalls.ts
core/tools/systemMessageTools/systemToolUtils.ts
core/tools/systemMessageTools/toolCodeblocks/buildSystemMessage.vitest.ts
core/tools/systemMessageTools/toolCodeblocks/detectToolCallStart.vitest.ts
core/tools/systemMessageTools/toolCodeblocks/index.ts
core/tools/systemMessageTools/toolCodeblocks/interceptSystemToolCalls.vitest.ts
core/tools/systemMessageTools/toolCodeblocks/parseSystemToolCall.ts
core/tools/systemMessageTools/toolCodeblocks/parseSystemToolCall.vitest.ts
core/tools/systemMessageTools/types.ts
core/tsconfig.json
core/tsconfig.npm.json
core/util/ca.ts
core/util/chatDescriber.ts
core/util/conversationCompaction.ts
core/util/errors.ts
core/util/fetchFavicon.ts
core/util/filesystem.ts
core/util/findLast.ts
core/util/generateRepoMap.ts
core/util/GlobalContext.ts
core/util/grepSearch.ts
core/util/grepSearch.vitest.ts
core/util/handlebars/handlebarUtils.ts
core/util/history.ts
core/util/historyUtils.ts
core/util/ideUtils.ts
core/util/incrementalParseJson.ts
core/util/index.ts
core/util/isAbortError.ts
core/util/Logger.ts
core/util/merge.ts
core/util/messageContent.ts
core/util/messageConversion.ts
core/util/parameters.ts
core/util/pathResolver.ts
core/util/paths.ts
core/util/pathToUri.ts
core/util/processTerminalStates.ts
core/util/ranges.ts
core/util/regexValidator.ts
core/util/regexValidator.vitest.ts
core/util/sanitization.vitest.ts
core/util/shellPath.ts
core/util/treeSitter.ts
core/util/tts.ts
core/util/uri.ts
core/util/url.ts
core/util/withExponentialBackoff.ts
core/vendor/package-lock.json
core/vendor/package.json
core/vitest.config.ts
extensions/cli/AGENTS.md
extensions/cli/build.mjs
extensions/cli/docs/artifact-uploads.md
extensions/cli/docs/storage-sync.md
extensions/cli/package-lock.json
extensions/cli/package.json
extensions/cli/README.md
extensions/cli/smoke-test.mjs
extensions/cli/spec/config-loading.md
extensions/cli/spec/ctrl-c-behavior.md
extensions/cli/spec/index.md
extensions/cli/spec/mcp.md
extensions/cli/spec/modes.md
extensions/cli/spec/onboarding.md
extensions/cli/spec/permissions.md
extensions/cli/spec/shell-mode.md
extensions/cli/spec/testing-strategies.md
extensions/cli/spec/tty-less-support.md
extensions/cli/spec/tui.md
extensions/cli/spec/wire-format.md
extensions/cli/src/__mocks__/auth/workos.ts
extensions/cli/src/__mocks__/logging.ts
extensions/cli/src/__mocks__/services/BaseService.ts
extensions/cli/src/__mocks__/services/index.ts
extensions/cli/src/__mocks__/services/ServiceContainerContext.ts
extensions/cli/src/__mocks__/systemMessage.ts
extensions/cli/src/__tests__/CtrlCProcessHandling.test.ts
extensions/cli/src/commands/chat.ts
extensions/cli/src/commands/checks.ts
extensions/cli/src/commands/commands.ts
extensions/cli/src/commands/ls.ts
extensions/cli/src/commands/review.ts
extensions/cli/src/commands/review/diffContext.ts
extensions/cli/src/commands/review/ReviewProgress.tsx
extensions/cli/src/commands/review/reviewWorker.ts
extensions/cli/src/commands/serve.helpers.ts
extensions/cli/src/commands/serve.test.ts
extensions/cli/src/commands/serve.ts
extensions/cli/src/compaction.infiniteLoop.test.ts
extensions/cli/src/compaction.test.ts
extensions/cli/src/compaction.ts
extensions/cli/src/config.test.ts
extensions/cli/src/config.ts
extensions/cli/src/configLoader.ts
extensions/cli/src/e2e/config-switching.test.tsx
extensions/cli/src/e2e/git-branch-display.test.ts
extensions/cli/src/e2e/headless-json-format.test.ts
extensions/cli/src/e2e/headless-permission-error.test.ts
extensions/cli/src/e2e/headless-tool-calls.test.ts
extensions/cli/src/e2e/local-config-switching.test.tsx
extensions/cli/src/e2e/resume-flag.test.ts
extensions/cli/src/env.ts
extensions/cli/src/environment/environmentHandler.ts
extensions/cli/src/flags/flagValidator.ts
extensions/cli/src/hooks/hookConfig.ts
extensions/cli/src/hooks/hookRunner.ts
extensions/cli/src/hooks/types.ts
extensions/cli/src/hooks/useService.ts
extensions/cli/src/hubLoader.ts
extensions/cli/src/index.ts
extensions/cli/src/infoScreen.ts
extensions/cli/src/integration/model-persistence-e2e.test.ts
extensions/cli/src/integration/model-persistence-unauthenticated.test.ts
extensions/cli/src/integration/model-persistence-user-flow.test.ts
extensions/cli/src/integration/rule-duplication.test.ts
extensions/cli/src/logging.ts
extensions/cli/src/onboarding.test.ts
extensions/cli/src/onboarding.ts
extensions/cli/src/permissions/permissionChecker.test.ts
extensions/cli/src/permissions/permissionChecker.ts
extensions/cli/src/permissions/permissionManager.test.ts
extensions/cli/src/permissions/policyWriter.ts
extensions/cli/src/permissions/yamlPermissions.test.ts
extensions/cli/src/services/agent-file-integration.test.ts
extensions/cli/src/services/AgentFileService.test.ts
extensions/cli/src/services/AgentFileService.ts
extensions/cli/src/services/ArtifactUploadService.ts
extensions/cli/src/services/AuthService.ts
extensions/cli/src/services/BackgroundJobService.ts
extensions/cli/src/services/BaseService.test.ts
extensions/cli/src/services/BaseService.ts
extensions/cli/src/services/ChatHistoryService.ts
extensions/cli/src/services/circular-dependencies.test.ts
extensions/cli/src/services/ConfigService.test.ts
extensions/cli/src/services/ConfigService.ts
extensions/cli/src/services/FileIndexService.ts
extensions/cli/src/services/GitAiIntegrationService.test.ts
extensions/cli/src/services/index.ts
extensions/cli/src/services/MCPService.test.ts
extensions/cli/src/services/MCPService.ts
extensions/cli/src/services/mcpTransports.ts
extensions/cli/src/services/ModelService.test.ts
extensions/cli/src/services/ModelService.ts
extensions/cli/src/services/ResourceMonitoringService.ts
extensions/cli/src/services/ServiceContainer.ts
extensions/cli/src/services/StorageSyncService.test.ts
extensions/cli/src/services/StorageSyncService.ts
extensions/cli/src/services/SystemMessageService.test.ts
extensions/cli/src/services/ToolPermissionService.modes.test.ts
extensions/cli/src/services/ToolPermissionService.ts
extensions/cli/src/services/types.ts
extensions/cli/src/session.test.ts
extensions/cli/src/session.ts
extensions/cli/src/shared-options.ts
extensions/cli/src/slashCommands.info.test.ts
extensions/cli/src/slashCommands.test.ts
extensions/cli/src/slashCommands.ts
extensions/cli/src/smoke-api/smoke-api-helpers.ts
extensions/cli/src/stream/handleToolCalls.test.ts
extensions/cli/src/stream/handleToolCalls.ts
extensions/cli/src/stream/streamChatResponse.autoCompaction.test.ts
extensions/cli/src/stream/streamChatResponse.autoCompaction.ts
extensions/cli/src/stream/streamChatResponse.autoContinuation.test.ts
extensions/cli/src/stream/streamChatResponse.getAllTools.test.ts
extensions/cli/src/stream/streamChatResponse.helpers.ts
extensions/cli/src/stream/streamChatResponse.modeSwitch.test.ts
extensions/cli/src/stream/streamChatResponse.systemMessage.test.ts
extensions/cli/src/stream/streamChatResponse.test.ts
extensions/cli/src/stream/streamChatResponse.ts
extensions/cli/src/subagent/executor.ts
extensions/cli/src/subagent/get-agents.ts
extensions/cli/src/subagent/index.ts
extensions/cli/src/systemMessage.test.ts
extensions/cli/src/systemMessage.ts
extensions/cli/src/test-helpers/__tests__/testServiceContainer.test.ts
extensions/cli/src/test-helpers/cli-helpers.ts
extensions/cli/src/test-helpers/renderWithServices.tsx
extensions/cli/src/test-helpers/testServiceContainer.ts
extensions/cli/src/test-helpers/ui-test-context-minimal.ts
extensions/cli/src/tools/applyToolOverrides.test.ts
extensions/cli/src/tools/applyToolOverrides.ts
extensions/cli/src/tools/askQuestion.ts
extensions/cli/src/tools/checkBackgroundJob.ts
extensions/cli/src/tools/edit.test.ts
extensions/cli/src/tools/edit.ts
extensions/cli/src/tools/exit.ts
extensions/cli/src/tools/fetch.test.ts
extensions/cli/src/tools/fetch.ts
extensions/cli/src/tools/gitAiIntegration.test.ts
extensions/cli/src/tools/index.tsx
extensions/cli/src/tools/listFiles.ts
extensions/cli/src/tools/multiEdit.test.ts
extensions/cli/src/tools/multiEdit.ts
extensions/cli/src/tools/preprocess.test.ts
extensions/cli/src/tools/readFile.ts
extensions/cli/src/tools/reportFailure.ts
extensions/cli/src/tools/runTerminalCommand.test.ts
extensions/cli/src/tools/runTerminalCommand.ts
extensions/cli/src/tools/searchCode.test.ts
extensions/cli/src/tools/searchCode.ts
extensions/cli/src/tools/skills.test.ts
extensions/cli/src/tools/skills.ts
extensions/cli/src/tools/status.ts
extensions/cli/src/tools/subagent.test.ts
extensions/cli/src/tools/subagent.ts
extensions/cli/src/tools/uploadArtifact.ts
extensions/cli/src/tools/viewDiff.ts
extensions/cli/src/tools/writeChecklist.ts
extensions/cli/src/tools/writeFile.ts
extensions/cli/src/ui/__tests__/CtrlC.test.tsx
extensions/cli/src/ui/__tests__/CtrlCInputClearing.test.tsx
extensions/cli/src/ui/__tests__/mockRemoteServer.ts
extensions/cli/src/ui/__tests__/TUIChat.compactionCancellation.test.tsx
extensions/cli/src/ui/__tests__/TUIChat.dualModeHelper.tsx
extensions/cli/src/ui/__tests__/TUIChat.editMessage.test.tsx
extensions/cli/src/ui/__tests__/TUIChat.interruption.minimal.test.tsx
extensions/cli/src/ui/__tests__/TUIChat.permissionPolicyReload.test.tsx
extensions/cli/src/ui/__tests__/TUIChat.streamStopping.test.tsx
extensions/cli/src/ui/__tests__/TUIChat.testHelper.ts
extensions/cli/src/ui/__tests__/TUIChat.toolDisplay.test.tsx
extensions/cli/src/ui/__tests__/TUIChat.toolPermission.test.tsx
extensions/cli/src/ui/ColoredDiff.test.ts
extensions/cli/src/ui/ColoredDiff.tsx
extensions/cli/src/ui/components/ActionStatus.tsx
extensions/cli/src/ui/components/BottomStatusBar.tsx
extensions/cli/src/ui/components/ChecklistDisplay.tsx
extensions/cli/src/ui/components/MemoizedMessage.tsx
extensions/cli/src/ui/components/ModeIndicator.test.tsx
extensions/cli/src/ui/components/ModeIndicator.tsx
extensions/cli/src/ui/components/QuizPrompt.tsx
extensions/cli/src/ui/components/ResourceDebugBar.tsx
extensions/cli/src/ui/components/ScreenContent.tsx
extensions/cli/src/ui/components/SessionSelectorWithLoading.tsx
extensions/cli/src/ui/components/ToolPermissionRequest.tsx
extensions/cli/src/ui/components/ToolPermissionSelector.tsx
extensions/cli/src/ui/components/ToolPreview.tsx
extensions/cli/src/ui/ConfigSelector.tsx
extensions/cli/src/ui/context/NavigationContext.tsx
extensions/cli/src/ui/DiffViewer.tsx
extensions/cli/src/ui/EditMessageSelector.test.tsx
extensions/cli/src/ui/EditMessageSelector.tsx
extensions/cli/src/ui/FileSearchUI.tsx
extensions/cli/src/ui/hooks/useChat.clear.test.ts
extensions/cli/src/ui/hooks/useChat.helpers.ts
extensions/cli/src/ui/hooks/useChat.imageProcessing.ts
extensions/cli/src/ui/hooks/useChat.remote.helpers.ts
extensions/cli/src/ui/hooks/useChat.shellMode.test.ts
extensions/cli/src/ui/hooks/useChat.stream.helpers.ts
extensions/cli/src/ui/hooks/useChat.ts
extensions/cli/src/ui/hooks/useChat.types.ts
extensions/cli/src/ui/hooks/useClipboardMonitor.ts
extensions/cli/src/ui/hooks/useTerminalSize.ts
extensions/cli/src/ui/hooks/useUserInput.ts
extensions/cli/src/ui/ImagePaste.test.ts
extensions/cli/src/ui/index.ts
extensions/cli/src/ui/IntroMessage.tsx
extensions/cli/src/ui/JobsSelector.tsx
extensions/cli/src/ui/LoadingAnimation.tsx
extensions/cli/src/ui/LoadingText.tsx
extensions/cli/src/ui/MarkdownRenderer.test.tsx
extensions/cli/src/ui/MarkdownRenderer.tsx
extensions/cli/src/ui/MCPSelector.tsx
extensions/cli/src/ui/ModelCapabilityWarning.tsx
extensions/cli/src/ui/ModelSelector.tsx
extensions/cli/src/ui/Selector.tsx
extensions/cli/src/ui/SessionPreview.tsx
extensions/cli/src/ui/SessionSelector.tsx
extensions/cli/src/ui/SlashCommandUI.tsx
extensions/cli/src/ui/Timer.tsx
extensions/cli/src/ui/TipsDisplay.test.tsx
extensions/cli/src/ui/TipsDisplay.tsx
extensions/cli/src/ui/ToolResultSummary.tsx
extensions/cli/src/ui/TUIChat.tsx
extensions/cli/src/ui/UserInput.keyboard.test.ts
extensions/cli/src/ui/UserInput.tsx
extensions/cli/src/util/apiClient.ts
extensions/cli/src/util/apiKeyValidation.ts
extensions/cli/src/util/clipboard.test.ts
extensions/cli/src/util/exit.ts
extensions/cli/src/util/exponentialBackoff.ts
extensions/cli/src/util/fileWatcher.ts
extensions/cli/src/util/formatError.ts
extensions/cli/src/util/isInHomeDirectory.test.ts
extensions/cli/src/util/loadMarkdownSkills.test.ts
extensions/cli/src/util/loadMarkdownSkills.ts
extensions/cli/src/util/logger.ts
extensions/cli/src/util/prompt.test.ts
extensions/cli/src/util/tokenizer.contextValidation.test.ts
extensions/cli/src/util/tokenizer.ts
extensions/cli/src/util/truncateOutput.test.ts
extensions/cli/src/util/withExponentialBackoff.test.ts
extensions/cli/src/util/yamlConfigUpdater.test.ts
extensions/cli/src/util/yamlConfigUpdater.ts
extensions/cli/src/version.ts
extensions/cli/tsconfig.json
extensions/cli/validate-aliases.mjs
extensions/cli/vitest.config.ts
extensions/cli/vitest.e2e.config.ts
extensions/cli/vitest.setup.ts
extensions/vscode/.gitignore
extensions/vscode/.vscodeignore
extensions/vscode/config_schema.json
extensions/vscode/continue_tutorial.py
extensions/vscode/CONTRIBUTING.md
extensions/vscode/e2e/actions/Autocomplete.actions.ts
extensions/vscode/e2e/actions/Edit.actions.ts
extensions/vscode/e2e/actions/Global.actions.ts
extensions/vscode/e2e/actions/GUI.actions.ts
extensions/vscode/e2e/actions/KeyboardShortcuts.actions.ts
extensions/vscode/e2e/actions/NextEdit.actions.ts
extensions/vscode/e2e/constants.ts
extensions/vscode/e2e/get-latest-vsix.sh
extensions/vscode/e2e/selectors/GUI.selectors.ts
extensions/vscode/e2e/test-continue-yaml/config.yaml
extensions/vscode/e2e/test-continue/config.json
extensions/vscode/e2e/tests/Autocomplete.test.ts
extensions/vscode/e2e/tests/Edit.test.ts
extensions/vscode/e2e/tests/GUI.test.ts
extensions/vscode/e2e/tests/KeyboardShortcuts.test.ts
extensions/vscode/e2e/tests/PromptFile.test.ts
extensions/vscode/e2e/TestUtils.ts
extensions/vscode/media/icon.png
extensions/vscode/media/sidebar-icon.png
extensions/vscode/package-lock.json
extensions/vscode/package.json
extensions/vscode/README.md
extensions/vscode/scripts/download-copy-sqlite.js
extensions/vscode/scripts/esbuild.js
extensions/vscode/scripts/generate-copy-config.js
extensions/vscode/scripts/install-copy-nodemodule.js
extensions/vscode/scripts/package.js
extensions/vscode/scripts/prepackage-cross-platform.js
extensions/vscode/scripts/prepackage.js
extensions/vscode/scripts/utils.js
extensions/vscode/src/activation/activate.ts
extensions/vscode/src/activation/api.ts
extensions/vscode/src/activation/InlineTipManager.ts
extensions/vscode/src/activation/JumpManager.ts
extensions/vscode/src/activation/JumpManager.vitest.ts
extensions/vscode/src/activation/languageClient.ts
extensions/vscode/src/activation/NextEditWindowManager.ts
extensions/vscode/src/activation/NextEditWindowManager.vitest.ts
extensions/vscode/src/activation/proxy.ts
extensions/vscode/src/activation/SelectionChangeManager.ts
extensions/vscode/src/activation/SelectionChangeManager.vitest.ts
extensions/vscode/src/apply/ApplyManager.ts
extensions/vscode/src/apply/utils.ts
extensions/vscode/src/autocomplete/__tests__/ContinueCompletionProvider.vitest.ts
extensions/vscode/src/autocomplete/completionProvider.ts
extensions/vscode/src/autocomplete/GhostTextAcceptanceTracker.ts
extensions/vscode/src/autocomplete/GhostTextAcceptanceTracker.vitest.ts
extensions/vscode/src/autocomplete/lsp.ts
extensions/vscode/src/autocomplete/recentlyEdited.ts
extensions/vscode/src/autocomplete/RecentlyVisitedRangesService.ts
extensions/vscode/src/autocomplete/statusBar.ts
extensions/vscode/src/commands.ts
extensions/vscode/src/ContinueConsoleWebviewViewProvider.ts
extensions/vscode/src/ContinueGUIWebviewViewProvider.ts
extensions/vscode/src/debug/debug.ts
extensions/vscode/src/diff/processDiff.ts
extensions/vscode/src/diff/vertical/decorations.ts
extensions/vscode/src/diff/vertical/handler.ts
extensions/vscode/src/diff/vertical/manager.ts
extensions/vscode/src/diff/vertical/util.ts
extensions/vscode/src/extension.ts
extensions/vscode/src/extension/ConfigYamlDocumentLinkProvider.ts
extensions/vscode/src/extension/VsCodeExtension.ts
extensions/vscode/src/extension/VsCodeMessenger.ts
extensions/vscode/src/lang-server/codeLens/providers/ConfigJsonConverterCodeLensProvider.ts
extensions/vscode/src/lang-server/codeLens/providers/DownloadYamlExtensionCodeLensProvider.ts
extensions/vscode/src/lang-server/codeLens/providers/QuickActionsCodeLensProvider.ts
extensions/vscode/src/lang-server/codeLens/providers/SuggestionsCodeLensProvider.ts
extensions/vscode/src/lang-server/codeLens/providers/VerticalPerLineCodeLensProvider.ts
extensions/vscode/src/lang-server/codeLens/registerAllCodeLensProviders.ts
extensions/vscode/src/lang-server/promptFileCompletions.ts
extensions/vscode/src/otherExtensions/git.d.ts
extensions/vscode/src/quickEdit/AddCurrentSelection.ts
extensions/vscode/src/quickEdit/ContextProvidersQuickPick.ts
extensions/vscode/src/quickEdit/EditDecorationManager.ts
extensions/vscode/src/quickEdit/HistoryQuickPick.ts
extensions/vscode/src/quickEdit/QuickEditQuickPick.ts
extensions/vscode/src/stubs/promiseUtils.ts
extensions/vscode/src/stubs/SecretStorage.ts
extensions/vscode/src/suggestions.ts
extensions/vscode/src/terminal/terminalEmulator.ts
extensions/vscode/src/util/addCode.ts
extensions/vscode/src/util/battery.ts
extensions/vscode/src/util/cleanSlate.ts
extensions/vscode/src/util/editLoggingUtils.ts
extensions/vscode/src/util/expandSnippet.ts
extensions/vscode/src/util/FileSearch.ts
extensions/vscode/src/util/getTheme.ts
extensions/vscode/src/util/ideUtils.ts
extensions/vscode/src/util/tutorial.ts
extensions/vscode/src/util/util.ts
extensions/vscode/src/util/vscode.ts
extensions/vscode/src/VsCodeIde.ts
extensions/vscode/src/webviewProtocol.ts
extensions/vscode/tsconfig.e2e.json
extensions/vscode/tsconfig.json
extensions/vscode/vitest.config.ts
extensions/vscode/vsc-extension-quickstart.md
gui/package-lock.json
gui/package.json
gui/postcss.config.cjs
gui/public/logos/anthropic.png
gui/public/logos/gemini.png
gui/public/logos/llamacpp.png
gui/public/logos/openai.png
gui/README.md
gui/src/App.tsx
gui/src/components/AcceptRejectDiffButtons.tsx
gui/src/components/AssistantAndOrgListbox/AssistantIcon.tsx
gui/src/components/AssistantAndOrgListbox/AssistantOption.tsx
gui/src/components/AssistantAndOrgListbox/AssistantOptions.tsx
gui/src/components/AssistantAndOrgListbox/index.tsx
gui/src/components/AssistantAndOrgListbox/SelectedAssistantButton.tsx
gui/src/components/AssistantAndOrgListbox/shared.tsx
gui/src/components/BackgroundMode/AgentsList.tsx
gui/src/components/BackgroundMode/BackgroundModeView.tsx
gui/src/components/config/FatalErrorNotice.tsx
gui/src/components/console/Details.tsx
gui/src/components/console/End.tsx
gui/src/components/console/Expander.tsx
gui/src/components/console/Layout.tsx
gui/src/components/console/List.tsx
gui/src/components/console/ListItem.tsx
gui/src/components/console/Message.tsx
gui/src/components/console/Result.tsx
gui/src/components/console/ResultGroup.tsx
gui/src/components/console/Start.tsx
gui/src/components/console/StatusIcon.tsx
gui/src/components/console/TotalUsage.tsx
gui/src/components/ConversationStarters/__tests__/utils.test.ts
gui/src/components/ConversationStarters/ConversationStarterCard.tsx
gui/src/components/ConversationStarters/ConversationStarterCards.tsx
gui/src/components/ConversationStarters/utils.ts
gui/src/components/DeprecationBanner.tsx
gui/src/components/dialogs/AddDocsDialog.tsx
gui/src/components/dialogs/AddRuleDialog.tsx
gui/src/components/dialogs/ConfirmationDialog.test.tsx
gui/src/components/dialogs/ConfirmationDialog.tsx
gui/src/components/dialogs/index.tsx
gui/src/components/DropdownButton.tsx
gui/src/components/FileIcon.tsx
gui/src/components/find/FindWidget.tsx
gui/src/components/find/findWidgetSearch.ts
gui/src/components/find/useDebounce.ts
gui/src/components/find/useElementSize.ts
gui/src/components/gui/Alert.tsx
gui/src/components/gui/CopyIconButton.tsx
gui/src/components/gui/HeaderButtonWithToolTip.tsx
gui/src/components/gui/Shortcut.test.tsx
gui/src/components/gui/Shortcut.tsx
gui/src/components/gui/Switch.tsx
gui/src/components/gui/TimelineItem.tsx
gui/src/components/gui/Tooltip.tsx
gui/src/components/History/HistoryTableRow.tsx
gui/src/components/History/index.tsx
gui/src/components/History/util.ts
gui/src/components/indexing/ChatIndexingPeeks.tsx
gui/src/components/InfoHover.tsx
gui/src/components/Layout.tsx
gui/src/components/loaders/Loader.tsx
gui/src/components/loaders/RingLoader.tsx
gui/src/components/mainInput/AtMentionDropdown/index.tsx
gui/src/components/mainInput/belowMainInput/ContextItemsPeek.tsx
gui/src/components/mainInput/belowMainInput/NewSessionButton.tsx
gui/src/components/mainInput/belowMainInput/RulesPeek.tsx
gui/src/components/mainInput/belowMainInput/ThinkingBlockPeek.tsx
gui/src/components/mainInput/ContextStatus.tsx
gui/src/components/mainInput/ContinueInputBox.tsx
gui/src/components/mainInput/icons.ts
gui/src/components/mainInput/InlineErrorMessage.tsx
gui/src/components/mainInput/InputToolbar.tsx
gui/src/components/mainInput/Lump/index.tsx
gui/src/components/mainInput/Lump/LumpToolbar/BlockSettingsTopToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/EditOutcomeToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/EditToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/GeneratingIndicator.tsx
gui/src/components/mainInput/Lump/LumpToolbar/IsApplyingToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/LumpToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/PendingApplyStatesToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/PendingToolCallToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/StreamingToolbar.tsx
gui/src/components/mainInput/Lump/LumpToolbar/TtsActiveToolbar.tsx
gui/src/components/mainInput/Lump/useEditBlock.ts
gui/src/components/mainInput/TipTapEditor/components/DragOverlay.tsx
gui/src/components/mainInput/TipTapEditor/components/ExpandableToolbarPreview.tsx
gui/src/components/mainInput/TipTapEditor/components/NodeViewWrapper.tsx
gui/src/components/mainInput/TipTapEditor/components/StyledComponents.ts
gui/src/components/mainInput/TipTapEditor/extensions/CodeBlock/CodeBlockPreview.test.tsx
gui/src/components/mainInput/TipTapEditor/extensions/CodeBlock/CodeBlockPreview.tsx
gui/src/components/mainInput/TipTapEditor/extensions/Mention.ts
gui/src/components/mainInput/TipTapEditor/extensions/Prompt/PromptBlock.ts
gui/src/components/mainInput/TipTapEditor/extensions/Prompt/PromptBlockPreview.tsx
gui/src/components/mainInput/TipTapEditor/extensions/SlashCommand.ts
gui/src/components/mainInput/TipTapEditor/extensions/types.ts
gui/src/components/mainInput/TipTapEditor/MainEditorProvider.tsx
gui/src/components/mainInput/TipTapEditor/TipTapEditor.tsx
gui/src/components/mainInput/TipTapEditor/useMainEditorWebviewListeners.ts
gui/src/components/mainInput/TipTapEditor/utils/editorConfig.ts
gui/src/components/mainInput/TipTapEditor/utils/getSuggestion.ts
gui/src/components/mainInput/TipTapEditor/utils/imageUtils.ts
gui/src/components/mainInput/TipTapEditor/utils/insertCurrentFileContextMention.ts
gui/src/components/mainInput/TipTapEditor/utils/keyHandlers.ts
gui/src/components/mainInput/TipTapEditor/utils/processEditorContent.test.ts
gui/src/components/mainInput/TipTapEditor/utils/processEditorContent.ts
gui/src/components/mainInput/TipTapEditor/utils/renderMcpPrompt.ts
gui/src/components/mainInput/TipTapEditor/utils/renderPromptv1.test.ts
gui/src/components/mainInput/TipTapEditor/utils/renderPromptv1.ts
gui/src/components/mainInput/TipTapEditor/utils/renderPromptv2.test.ts
gui/src/components/mainInput/TipTapEditor/utils/renderPromptv2.ts
gui/src/components/mainInput/TipTapEditor/utils/renderSlashCommand.ts
gui/src/components/mainInput/TipTapEditor/utils/resolveEditorContent.ts
gui/src/components/mainInput/types.d.ts
gui/src/components/mainInput/util/handleMetaKeyIssues.ts
gui/src/components/mainInput/util/index.ts
gui/src/components/modelSelection/ModelCard.tsx
gui/src/components/modelSelection/ModelProviderTag.tsx
gui/src/components/modelSelection/ModelSelect.tsx
gui/src/components/modelSelection/ModelSelectionListbox.tsx
gui/src/components/modelSelection/utils.ts
gui/src/components/ModeSelect/ModeIcon.tsx
gui/src/components/ModeSelect/ModeSelect.tsx
gui/src/components/OnboardingCard/components/OnboardingCardLanding.tsx
gui/src/components/OnboardingCard/components/OnboardingCardTabs.tsx
gui/src/components/OnboardingCard/components/OnboardingLocalTab.tsx
gui/src/components/OnboardingCard/components/OnboardingProvidersTab.tsx
gui/src/components/OnboardingCard/hooks/useOnboardingCard.ts
gui/src/components/OnboardingCard/hooks/useSubmitOnboarding.ts
gui/src/components/OnboardingCard/utils.ts
gui/src/components/ReusableCard.tsx
gui/src/components/SafeImg.tsx
gui/src/components/StepContainer/ConversationSummary.tsx
gui/src/components/StepContainer/ResponseActions.tsx
gui/src/components/StepContainer/StepContainer.tsx
gui/src/components/StepContainer/ThinkingIndicator.tsx
gui/src/components/StyledMarkdownPreview/FilenameLink.tsx
gui/src/components/StyledMarkdownPreview/index.tsx
gui/src/components/StyledMarkdownPreview/MermaidBlock.tsx
gui/src/components/StyledMarkdownPreview/rehypeHighlightPlugin.ts
gui/src/components/StyledMarkdownPreview/SecureImageComponent.test.tsx
gui/src/components/StyledMarkdownPreview/SecureImageComponent.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/ApplyActions.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/CollapsibleContainer.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/CopyButton.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/CreateFileButton.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/FileInfo.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/index.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/InsertButton.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/RunInTerminalButton.tsx
gui/src/components/StyledMarkdownPreview/StepContainerPreToolbar/ToolbarButtonWithTooltip.tsx
gui/src/components/StyledMarkdownPreview/SymbolLink.tsx
gui/src/components/StyledMarkdownPreview/SyntaxHighlightedPre.tsx
gui/src/components/StyledMarkdownPreview/utils.ts
gui/src/components/StyledMarkdownPreview/utils/patchNestedMarkdown.ts
gui/src/components/StyledMarkdownPreview/utils/remarkTables.tsx
gui/src/components/TabBar/TabBar.tsx
gui/src/components/ToggleDiv.tsx
gui/src/components/ui/Button.tsx
gui/src/components/ui/Card.tsx
gui/src/components/ui/EmptyState.tsx
gui/src/components/ui/font.ts
gui/src/components/ui/Listbox.tsx
gui/src/components/ui/TabButton.tsx
gui/src/components/ui/TabGroup.tsx
gui/src/components/ui/Toggle.tsx
gui/src/components/UnifiedTerminal/UnifiedTerminal.test.tsx
gui/src/components/UnifiedTerminal/UnifiedTerminal.tsx
gui/src/console.tsx
gui/src/context/Auth.tsx
gui/src/context/IdeMessenger.tsx
gui/src/context/LocalStorage.tsx
gui/src/context/MockIdeMessenger.ts
gui/src/context/SubmenuContextProviders.tsx
gui/src/context/VscTheme.tsx
gui/src/forms/AddModelForm.tsx
gui/src/hooks/ParallelListeners.tsx
gui/src/hooks/useAppendedString.ts
gui/src/hooks/useArrayState.ts
gui/src/hooks/useBookmarkedSlashCommands.ts
gui/src/hooks/useCopy.tsx
gui/src/hooks/useIdeMessengerRequest.ts
gui/src/hooks/useInputHistory.ts
gui/src/hooks/useLLMLog.ts
gui/src/hooks/useLLMSummary.ts
gui/src/hooks/useNavigationListener.tsx
gui/src/hooks/useRenderDebug.tsx
gui/src/hooks/useTotalUsage.ts
gui/src/hooks/useUpdatingRef.tsx
gui/src/hooks/useWebviewListener.ts
gui/src/index.css
gui/src/indexConsole.css
gui/src/main.tsx
gui/src/pages/AddNewModel/configs/completionParamsInputs.ts
gui/src/pages/AddNewModel/configs/fetchProviderModels.ts
gui/src/pages/AddNewModel/configs/models.ts
gui/src/pages/AddNewModel/configs/providers.ts
gui/src/pages/config/components/ConfigHeader.tsx
gui/src/pages/config/components/ConfigItemSelect.tsx
gui/src/pages/config/components/ConfigRow.tsx
gui/src/pages/config/components/ConfigSection.tsx
gui/src/pages/config/components/ConfigSubsection.tsx
gui/src/pages/config/components/ModelRoleRow.tsx
gui/src/pages/config/components/ModelRoleSelector.tsx
gui/src/pages/config/components/ToolPoliciesGroup.tsx
gui/src/pages/config/components/ToolPolicyItem.tsx
gui/src/pages/config/components/UserSetting.tsx
gui/src/pages/config/configTabs.tsx
gui/src/pages/config/features/indexing/IndexingProgress.tsx
gui/src/pages/config/features/indexing/IndexingProgressBar.tsx
gui/src/pages/config/features/indexing/IndexingProgressErrorText.tsx
gui/src/pages/config/features/indexing/IndexingProgressIndicator.tsx
gui/src/pages/config/features/indexing/IndexingProgressSubtext.tsx
gui/src/pages/config/features/indexing/IndexingProgressTitleText.tsx
gui/src/pages/config/features/keyboard/KeyboardShortcuts.tsx
gui/src/pages/config/index.tsx
gui/src/pages/config/sections/ConfigsSection.tsx
gui/src/pages/config/sections/docs/DocsDetailsDialog.tsx
gui/src/pages/config/sections/docs/DocsIndexingPeeks.tsx
gui/src/pages/config/sections/docs/DocsIndexingStatus.test.tsx
gui/src/pages/config/sections/docs/DocsIndexingStatus.tsx
gui/src/pages/config/sections/docs/DocsSection.tsx
gui/src/pages/config/sections/docs/IndexedPagesTooltip.test.tsx
gui/src/pages/config/sections/docs/IndexedPagesTooltip.tsx
gui/src/pages/config/sections/docs/StatusIndicator.tsx
gui/src/pages/config/sections/DocsSection.tsx
gui/src/pages/config/sections/HelpSection.tsx
gui/src/pages/config/sections/IndexingSettingsSection.tsx
gui/src/pages/config/sections/ModelsSection.tsx
gui/src/pages/config/sections/RulesSection.tsx
gui/src/pages/config/sections/ToolsSection.tsx
gui/src/pages/config/sections/UserSettingsSection.tsx
gui/src/pages/error.tsx
gui/src/pages/gui/chat-tests/Chat.test.tsx
gui/src/pages/gui/chat-tests/EditToolScenarios.test.tsx
gui/src/pages/gui/chat-tests/ParallelToolCallsActions.test.tsx
gui/src/pages/gui/chat-tests/ParallelToolCallsBasic.test.tsx
gui/src/pages/gui/chat-tests/ParallelToolCallsStreaming.test.tsx
gui/src/pages/gui/Chat.tsx
gui/src/pages/gui/EmptyChatBody.tsx
gui/src/pages/gui/ExploreDialogWatcher.tsx
gui/src/pages/gui/index.tsx
gui/src/pages/gui/StreamError.tsx
gui/src/pages/gui/ToolCallDiv/EditFile.tsx
gui/src/pages/gui/ToolCallDiv/FindAndReplace.test.tsx
gui/src/pages/gui/ToolCallDiv/FindAndReplace.tsx
gui/src/pages/gui/ToolCallDiv/FunctionSpecificToolCallDiv.tsx
gui/src/pages/gui/ToolCallDiv/GroupedToolCallHeader.tsx
gui/src/pages/gui/ToolCallDiv/index.tsx
gui/src/pages/gui/ToolCallDiv/IndicatorBar.tsx
gui/src/pages/gui/ToolCallDiv/MCPAppRenderer.tsx
gui/src/pages/gui/ToolCallDiv/RunTerminalCommand.test.tsx
gui/src/pages/gui/ToolCallDiv/RunTerminalCommand.tsx
gui/src/pages/gui/ToolCallDiv/SimpleToolCallUI.tsx
gui/src/pages/gui/ToolCallDiv/TerminalCollapsibleContainer.tsx
gui/src/pages/gui/ToolCallDiv/ToolCallArgs.tsx
gui/src/pages/gui/ToolCallDiv/ToolCallDisplay.tsx
gui/src/pages/gui/ToolCallDiv/ToolCallStatusMessage.tsx
gui/src/pages/gui/ToolCallDiv/ToolTruncateHistoryIcon.tsx
gui/src/pages/gui/ToolCallDiv/utils.tsx
gui/src/pages/gui/useAutoScroll.ts
gui/src/pages/history/index.tsx
gui/src/pages/stats.tsx
gui/src/redux/hooks.ts
gui/src/redux/selectors/index.ts
gui/src/redux/selectors/selectActiveTools.ts
gui/src/redux/selectors/selectToolCalls.ts
gui/src/redux/slices/configSlice.ts
gui/src/redux/slices/editState.ts
gui/src/redux/slices/indexingSlice.ts
gui/src/redux/slices/profilesSlice.ts
gui/src/redux/slices/sessionSlice.test.ts
gui/src/redux/slices/sessionSlice.ts
gui/src/redux/slices/tabsSlice.ts
gui/src/redux/slices/uiSlice.ts
gui/src/redux/store.ts
gui/src/redux/thunks/callToolById.ts
gui/src/redux/thunks/cancelStream.ts
gui/src/redux/thunks/cancelToolCall.ts
gui/src/redux/thunks/edit.ts
gui/src/redux/thunks/evaluateToolPolicies.ts
gui/src/redux/thunks/handleApplyStateUpdate.test.ts
gui/src/redux/thunks/handleApplyStateUpdate.ts
gui/src/redux/thunks/moveTerminalProcessToBackground.ts
gui/src/redux/thunks/preprocessToolCallArgs.ts
gui/src/redux/thunks/session.ts
gui/src/redux/thunks/streamNormalInput.ts
gui/src/redux/thunks/streamResponse_errorHandling.test.ts
gui/src/redux/thunks/streamResponse_toolCalls.test.ts
gui/src/redux/thunks/streamResponse.test.ts
gui/src/redux/thunks/streamResponse.ts
gui/src/redux/thunks/streamResponseAfterToolCall.ts
gui/src/redux/thunks/streamThunkWrapper.tsx
gui/src/redux/thunks/updateFileSymbols.ts
gui/src/redux/thunks/updateSelectedModelByRole.ts
gui/src/redux/util/constructMessages.test.ts
gui/src/redux/util/constructMessages.ts
gui/src/redux/util/getBaseSystemMessage.test.ts
gui/src/redux/util/getBaseSystemMessage.ts
gui/src/redux/util/index.test.ts
gui/src/redux/util/index.ts
gui/src/styles/theme.ts
gui/src/styles/ThemePage.tsx
gui/src/styles/utils.ts
gui/src/util/clientTools/callClientTool.ts
gui/src/util/clientTools/editImpl.ts
gui/src/util/clientTools/multiEditImpl.test.ts
gui/src/util/clientTools/multiEditImpl.ts
gui/src/util/clientTools/singleFindAndReplaceImpl.test.ts
gui/src/util/clientTools/singleFindAndReplaceImpl.ts
gui/src/util/compactConversation.ts
gui/src/util/errorAnalysis.test.ts
gui/src/util/errorAnalysis.ts
gui/src/util/index.ts
gui/src/util/localStorage.ts
gui/src/util/migrateLocalStorage.ts
gui/src/util/navigation.ts
gui/src/util/test/config.ts
gui/src/util/test/mockStore.ts
gui/src/util/test/render.tsx
gui/src/util/test/setupTests.ts
gui/src/util/test/utils.ts
gui/src/util/toolCallState.test.ts
gui/src/util/toolCallState.ts
gui/tailwind.config.cjs
gui/tsconfig.json
gui/tsconfig.node.json
gui/vite.config.ts
package-lock.json
package.json
packages/config-types/package-lock.json
packages/config-types/package.json
packages/config-types/src/index.ts
packages/config-types/tsconfig.json
packages/config-yaml/package-lock.json
packages/config-yaml/package.json
packages/config-yaml/src/__tests__/test-files/invokable-rules.yaml
packages/config-yaml/src/browser.ts
packages/config-yaml/src/interfaces/SecretResult.ts
packages/config-yaml/src/interfaces/slugs.ts
packages/config-yaml/src/load/getBlockType.ts
packages/config-yaml/src/load/merge.ts
packages/config-yaml/src/load/typeGuards.ts
packages/config-yaml/src/load/unroll.ts
packages/config-yaml/src/markdown/agentFiles.ts
packages/config-yaml/src/markdown/createMarkdownRule.ts
packages/config-yaml/src/markdown/markdownToRule.ts
packages/config-yaml/src/modelName.ts
packages/config-yaml/src/registryClient.ts
packages/config-yaml/src/schemas/index.ts
packages/config-yaml/src/schemas/mcp/convertJson.ts
packages/config-yaml/src/schemas/mcp/index.ts
packages/config-yaml/src/schemas/models.ts
packages/config-yaml/src/schemas/policy.ts
packages/config-yaml/src/scripts/generateJsonSchema.ts
packages/config-yaml/tsconfig.json
packages/continue-sdk/typescript/api/package.json
packages/continue-sdk/typescript/api/tsconfig.esm.json
packages/continue-sdk/typescript/api/tsconfig.json
packages/continue-sdk/typescript/package-lock.json
packages/continue-sdk/typescript/package.json
packages/continue-sdk/typescript/src/createOpenAIClient.ts
packages/continue-sdk/typescript/tsconfig.json
packages/fetch/package-lock.json
packages/fetch/package.json
packages/fetch/src/fetch.e2e.test.ts
packages/fetch/src/stream.test.ts
packages/fetch/src/stream.ts
packages/fetch/tsconfig.json
packages/fetch/vitest.config.ts
packages/llm-info/package-lock.json
packages/llm-info/package.json
packages/llm-info/README.md
packages/llm-info/src/types.ts
packages/llm-info/tsconfig.json
packages/openai-adapters/package-lock.json
packages/openai-adapters/package.json
packages/openai-adapters/README.md
packages/openai-adapters/src/apis/Anthropic.ts
packages/openai-adapters/src/apis/AnthropicCachingStrategies.ts
packages/openai-adapters/src/apis/base.ts
packages/openai-adapters/src/apis/Gemini.test.ts
packages/openai-adapters/src/apis/Gemini.ts
packages/openai-adapters/src/apis/Mock.ts
packages/openai-adapters/src/apis/OpenAI.ts
packages/openai-adapters/src/apis/openaiResponses.ts
packages/openai-adapters/src/index.ts
packages/openai-adapters/src/test/adapter-test-utils.ts
packages/openai-adapters/src/test/anthropic-adapter.vitest.ts
packages/openai-adapters/src/test/main.test.ts
packages/openai-adapters/src/test/openai-adapter.vitest.ts
packages/openai-adapters/src/test/util.ts
packages/openai-adapters/src/types.ts
packages/openai-adapters/src/util/gemini-types.ts
packages/openai-adapters/tsconfig.json
packages/terminal-security/package-lock.json
packages/terminal-security/package.json
packages/terminal-security/src/evaluateTerminalCommandSecurity.ts
packages/terminal-security/src/types.ts
packages/terminal-security/test/terminalCommandSecurity.test.ts
packages/terminal-security/tsconfig.json
README.md
scripts/build-packages.js
scripts/install-dependencies.ps1
scripts/install-dependencies.sh
scripts/oneper
scripts/util/index.js
SECURITY.md
worktree-config.yaml
```

## 追加したファイル

```text
.continue/prompts/migrate-styled-components-to-tailwind.md
.continue/prompts/stale-comments.md
.continue/prompts/update-llm-info.md
.continue/rules/41-enforcing-gui-conventions.md
.continue/rules/42-adding-protocol-messages.md
.continue/rules/43-adding-vscode-commands.md
.continue/skills/bigger-picture-description/SKILL.md
.continue/skills/colors/SKILL.md
.continue/skills/docs-style/SKILL.md
.continue/skills/react-best-practices/SKILL.md
.continue/skills/typescript-coding/SKILL.md
.continue/skills/typescript-testing/SKILL.md
AGENTS.md
core/config/markdown/loadMarkdownRules.vitest.ts
core/config/markdown/loadMarkdownSkills.vitest.ts
core/config/profile/loadRules.vitest.ts
core/context/providers/WebContextProvider.vitest.ts
core/data/devdataSqlite.vitest.ts
core/edit/streamDiffLines.vitest.ts
core/eslint.config.mjs
core/indexing/clearIndexes.vitest.ts
core/indexing/refreshIndex.vitest.ts
core/llm/embedPrefixes.vitest.ts
core/llm/llms/LlamaCpp.vitest.ts
core/llm/reasoningEfforts.ts
core/llm/reasoningEfforts.vitest.ts
core/llm/streamChatLogging.vitest.ts
core/llm/templates/chat.vitest.ts
core/llm/toolSupport.vitest.ts
core/llm/util/getSecureID.ts
core/promptFiles/getPromptFiles.vitest.ts
core/test/testEnv.vitest.ts
core/tools/definitions/countLines.ts
core/tools/definitions/createDir.ts
core/tools/definitions/getErrors.ts
core/tools/definitions/gitBranch.ts
core/tools/definitions/gitCheckout.ts
core/tools/definitions/gitCommit.ts
core/tools/definitions/gitDiff.ts
core/tools/definitions/gitLog.ts
core/tools/definitions/gitPull.ts
core/tools/definitions/gitPush.ts
core/tools/definitions/gitShow.ts
core/tools/definitions/gitStatus.ts
core/tools/definitions/grepFile.ts
core/tools/definitions/moveFile.ts
core/tools/definitions/readFileTail.ts
core/tools/definitions/readGrepFile.ts
core/tools/definitions/removeFile.ts
core/tools/implementations/codebaseTool.vitest.ts
core/tools/implementations/countLines.ts
core/tools/implementations/countLines.vitest.ts
core/tools/implementations/createDir.ts
core/tools/implementations/createDir.vitest.ts
core/tools/implementations/createRuleBlock.vitest.ts
core/tools/implementations/getErrors.ts
core/tools/implementations/getErrors.vitest.ts
core/tools/implementations/git.integration.vitest.ts
core/tools/implementations/git.ts
core/tools/implementations/git.vitest.ts
core/tools/implementations/gitBranch.ts
core/tools/implementations/gitBranch.vitest.ts
core/tools/implementations/gitCheckout.ts
core/tools/implementations/gitCheckout.vitest.ts
core/tools/implementations/gitCommit.ts
core/tools/implementations/gitCommit.vitest.ts
core/tools/implementations/gitDiff.ts
core/tools/implementations/gitDiff.vitest.ts
core/tools/implementations/gitLog.ts
core/tools/implementations/gitLog.vitest.ts
core/tools/implementations/gitPull.ts
core/tools/implementations/gitPull.vitest.ts
core/tools/implementations/gitPush.ts
core/tools/implementations/gitPush.vitest.ts
core/tools/implementations/gitShow.ts
core/tools/implementations/gitShow.vitest.ts
core/tools/implementations/gitStatus.ts
core/tools/implementations/gitStatus.vitest.ts
core/tools/implementations/gitTestMocks.ts
core/tools/implementations/globSearch.vitest.ts
core/tools/implementations/grepFile.ts
core/tools/implementations/grepFile.vitest.ts
core/tools/implementations/grepSearch.vitest.ts
core/tools/implementations/moveFile.ts
core/tools/implementations/moveFile.vitest.ts
core/tools/implementations/readFileContent.ts
core/tools/implementations/readFileLimit.vitest.ts
core/tools/implementations/readFileTail.ts
core/tools/implementations/readFileTail.vitest.ts
core/tools/implementations/readGrepFile.ts
core/tools/implementations/readGrepFile.vitest.ts
core/tools/implementations/removeFile.ts
core/tools/implementations/removeFile.vitest.ts
core/tools/implementations/resolveFileUri.ts
core/util/conversationCompaction.vitest.ts
core/util/nameOrder.ts
core/util/nameOrder.vitest.ts
core/util/treeSitter.vitest.ts
core/util/tts.vitest.ts
core/util/windowsShell.ts
core/util/windowsShell.vitest.ts
core/vendor/modules/@huggingface/tokenizers/dist/tokenizers.cjs
core/vendor/modules/@huggingface/tokenizers/LICENSE
core/vendor/modules/@huggingface/tokenizers/package.json
core/vendor/modules/@huggingface/tokenizers/README.md
core/vendor/modules/@huggingface/tokenizers/types/core/AddedToken.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/Decoder.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/BPE.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/ByteFallback.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/ByteLevel.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/create_decoder.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/CTC.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/Fuse.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/Metaspace.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/Replace.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/Sequence.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/Strip.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/decoder/WordPiece.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/Normalizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/BertNormalizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/create_normalizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/Lowercase.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/NFC.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/NFD.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/NFKC.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/NFKD.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/Precompiled.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/Prepend.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/Replace.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/Sequence.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/Strip.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/StripAccents.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/normalizer/UnicodeNormalizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/PostProcessor.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/postProcessor/BertProcessing.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/postProcessor/ByteLevel.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/postProcessor/create_post_processor.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/postProcessor/RobertaProcessing.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/postProcessor/Sequence.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/postProcessor/TemplateProcessing.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/PreTokenizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/BertPreTokenizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/ByteLevel.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/create_pre_tokenizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Digits.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/FixedLength.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Metaspace.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Punctuation.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Replace.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Sequence.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Split.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/Whitespace.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/preTokenizer/WhitespaceSplit.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/Tokenizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/TokenizerModel.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/tokenizerModelImplementations/BPE.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/tokenizerModelImplementations/create_tokenizer_model.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/tokenizerModelImplementations/Legacy.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/tokenizerModelImplementations/Unigram.d.ts
core/vendor/modules/@huggingface/tokenizers/types/core/tokenizerModelImplementations/WordPiece.d.ts
core/vendor/modules/@huggingface/tokenizers/types/decoders.d.ts
core/vendor/modules/@huggingface/tokenizers/types/index.d.ts
core/vendor/modules/@huggingface/tokenizers/types/models.d.ts
core/vendor/modules/@huggingface/tokenizers/types/normalizers.d.ts
core/vendor/modules/@huggingface/tokenizers/types/post-processors.d.ts
core/vendor/modules/@huggingface/tokenizers/types/pre-tokenizers.d.ts
core/vendor/modules/@huggingface/tokenizers/types/static/constants.d.ts
core/vendor/modules/@huggingface/tokenizers/types/static/tokenizer.d.ts
core/vendor/modules/@huggingface/tokenizers/types/static/types.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/Callable.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/core.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/data-structures/CharTrie.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/data-structures/DictionarySplitter.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/data-structures/LRUCache.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/data-structures/PriorityQueue.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/data-structures/TokenLattice.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/index.d.ts
core/vendor/modules/@huggingface/tokenizers/types/utils/maths.d.ts
core/vendor/modules/@huggingface/transformers/package.json
core/vendor/modules/@huggingface/transformers/README.md
core/vendor/modules/@huggingface/transformers/src/backends/onnx-node.js
core/vendor/modules/@huggingface/transformers/src/backends/onnx.js
core/vendor/modules/@huggingface/transformers/src/backends/utils/cacheWasm.js
core/vendor/modules/@huggingface/transformers/src/cache_utils.js
core/vendor/modules/@huggingface/transformers/src/configs.js
core/vendor/modules/@huggingface/transformers/src/env.js
core/vendor/modules/@huggingface/transformers/src/feature_extraction_utils.js
core/vendor/modules/@huggingface/transformers/src/generation/configuration_utils.js
core/vendor/modules/@huggingface/transformers/src/generation/logits_process.js
core/vendor/modules/@huggingface/transformers/src/generation/logits_sampler.js
core/vendor/modules/@huggingface/transformers/src/generation/parameters.js
core/vendor/modules/@huggingface/transformers/src/generation/stopping_criteria.js
core/vendor/modules/@huggingface/transformers/src/generation/streamers.js
core/vendor/modules/@huggingface/transformers/src/image_processors_utils.js
core/vendor/modules/@huggingface/transformers/src/models/afmoe/modeling_afmoe.js
core/vendor/modules/@huggingface/transformers/src/models/albert/modeling_albert.js
core/vendor/modules/@huggingface/transformers/src/models/albert/tokenization_albert.js
core/vendor/modules/@huggingface/transformers/src/models/apertus/modeling_apertus.js
core/vendor/modules/@huggingface/transformers/src/models/arcee/modeling_arcee.js
core/vendor/modules/@huggingface/transformers/src/models/audio_spectrogram_transformer/feature_extraction_audio_spectrogram_transformer.js
core/vendor/modules/@huggingface/transformers/src/models/audio_spectrogram_transformer/modeling_audio_spectrogram_transformer.js
core/vendor/modules/@huggingface/transformers/src/models/auto/feature_extraction_auto.js
core/vendor/modules/@huggingface/transformers/src/models/auto/image_processing_auto.js
core/vendor/modules/@huggingface/transformers/src/models/auto/modeling_auto.js
core/vendor/modules/@huggingface/transformers/src/models/auto/processing_auto.js
core/vendor/modules/@huggingface/transformers/src/models/auto/tokenization_auto.js
core/vendor/modules/@huggingface/transformers/src/models/bart/modeling_bart.js
core/vendor/modules/@huggingface/transformers/src/models/bart/tokenization_bart.js
core/vendor/modules/@huggingface/transformers/src/models/beit/image_processing_beit.js
core/vendor/modules/@huggingface/transformers/src/models/beit/modeling_beit.js
core/vendor/modules/@huggingface/transformers/src/models/bert/modeling_bert.js
core/vendor/modules/@huggingface/transformers/src/models/bert/tokenization_bert.js
core/vendor/modules/@huggingface/transformers/src/models/bit/image_processing_bit.js
core/vendor/modules/@huggingface/transformers/src/models/blenderbot_small/modeling_blenderbot_small.js
core/vendor/modules/@huggingface/transformers/src/models/blenderbot_small/tokenization_blenderbot_small.js
core/vendor/modules/@huggingface/transformers/src/models/blenderbot/modeling_blenderbot.js
core/vendor/modules/@huggingface/transformers/src/models/blenderbot/tokenization_blenderbot.js
core/vendor/modules/@huggingface/transformers/src/models/bloom/modeling_bloom.js
core/vendor/modules/@huggingface/transformers/src/models/bloom/tokenization_bloom.js
core/vendor/modules/@huggingface/transformers/src/models/camembert/modeling_camembert.js
core/vendor/modules/@huggingface/transformers/src/models/camembert/tokenization_camembert.js
core/vendor/modules/@huggingface/transformers/src/models/chatterbox/feature_extraction_chatterbox.js
core/vendor/modules/@huggingface/transformers/src/models/chatterbox/modeling_chatterbox.js
core/vendor/modules/@huggingface/transformers/src/models/chatterbox/processing_chatterbox.js
core/vendor/modules/@huggingface/transformers/src/models/chinese_clip/image_processing_chinese_clip.js
core/vendor/modules/@huggingface/transformers/src/models/chinese_clip/modeling_chinese_clip.js
core/vendor/modules/@huggingface/transformers/src/models/chmv2/image_processing_chmv2.js
core/vendor/modules/@huggingface/transformers/src/models/chmv2/modeling_chmv2.js
core/vendor/modules/@huggingface/transformers/src/models/clap/feature_extraction_clap.js
core/vendor/modules/@huggingface/transformers/src/models/clap/modeling_clap.js
core/vendor/modules/@huggingface/transformers/src/models/clip/image_processing_clip.js
core/vendor/modules/@huggingface/transformers/src/models/clip/modeling_clip.js
core/vendor/modules/@huggingface/transformers/src/models/clip/tokenization_clip.js
core/vendor/modules/@huggingface/transformers/src/models/clipseg/modeling_clipseg.js
core/vendor/modules/@huggingface/transformers/src/models/code_llama/tokenization_code_llama.js
core/vendor/modules/@huggingface/transformers/src/models/codegen/modeling_codegen.js
core/vendor/modules/@huggingface/transformers/src/models/codegen/tokenization_codegen.js
core/vendor/modules/@huggingface/transformers/src/models/cohere_asr/feature_extraction_cohere_asr.js
core/vendor/modules/@huggingface/transformers/src/models/cohere_asr/modeling_cohere_asr.js
core/vendor/modules/@huggingface/transformers/src/models/cohere_asr/processing_cohere_asr.js
core/vendor/modules/@huggingface/transformers/src/models/cohere_asr/tokenization_cohere_asr.js
core/vendor/modules/@huggingface/transformers/src/models/cohere/modeling_cohere.js
core/vendor/modules/@huggingface/transformers/src/models/cohere/tokenization_cohere.js
core/vendor/modules/@huggingface/transformers/src/models/cohere2/modeling_cohere2.js
core/vendor/modules/@huggingface/transformers/src/models/convbert/modeling_convbert.js
core/vendor/modules/@huggingface/transformers/src/models/convbert/tokenization_convbert.js
core/vendor/modules/@huggingface/transformers/src/models/convnext/image_processing_convnext.js
core/vendor/modules/@huggingface/transformers/src/models/convnext/modeling_convnext.js
core/vendor/modules/@huggingface/transformers/src/models/convnextv2/modeling_convnextv2.js
core/vendor/modules/@huggingface/transformers/src/models/d_fine/modeling_d_fine.js
core/vendor/modules/@huggingface/transformers/src/models/dac/feature_extraction_dac.js
core/vendor/modules/@huggingface/transformers/src/models/dac/modeling_dac.js
core/vendor/modules/@huggingface/transformers/src/models/deberta_v2/modeling_deberta_v2.js
core/vendor/modules/@huggingface/transformers/src/models/deberta_v2/tokenization_deberta_v2.js
core/vendor/modules/@huggingface/transformers/src/models/deberta/modeling_deberta.js
core/vendor/modules/@huggingface/transformers/src/models/deberta/tokenization_deberta.js
core/vendor/modules/@huggingface/transformers/src/models/decision_transformer/modeling_decision_transformer.js
core/vendor/modules/@huggingface/transformers/src/models/deepseek_v3/modeling_deepseek_v3.js
core/vendor/modules/@huggingface/transformers/src/models/deepseek_v4/modeling_deepseek_v4.js
core/vendor/modules/@huggingface/transformers/src/models/deit/image_processing_deit.js
core/vendor/modules/@huggingface/transformers/src/models/deit/modeling_deit.js
core/vendor/modules/@huggingface/transformers/src/models/depth_anything/modeling_depth_anything.js
core/vendor/modules/@huggingface/transformers/src/models/depth_pro/modeling_depth_pro.js
core/vendor/modules/@huggingface/transformers/src/models/detr/image_processing_detr.js
core/vendor/modules/@huggingface/transformers/src/models/detr/modeling_detr.js
core/vendor/modules/@huggingface/transformers/src/models/dinov2_with_registers/modeling_dinov2_with_registers.js
core/vendor/modules/@huggingface/transformers/src/models/dinov2/modeling_dinov2.js
core/vendor/modules/@huggingface/transformers/src/models/dinov3_convnext/modeling_dinov3_convnext.js
core/vendor/modules/@huggingface/transformers/src/models/dinov3_vit/image_processing_dinov3_vit.js
core/vendor/modules/@huggingface/transformers/src/models/dinov3_vit/modeling_dinov3_vit.js
core/vendor/modules/@huggingface/transformers/src/models/distilbert/modeling_distilbert.js
core/vendor/modules/@huggingface/transformers/src/models/distilbert/tokenization_distilbert.js
core/vendor/modules/@huggingface/transformers/src/models/donut_swin/modeling_donut_swin.js
core/vendor/modules/@huggingface/transformers/src/models/donut/image_processing_donut.js
core/vendor/modules/@huggingface/transformers/src/models/dpt/image_processing_dpt.js
core/vendor/modules/@huggingface/transformers/src/models/dpt/modeling_dpt.js
core/vendor/modules/@huggingface/transformers/src/models/efficientnet/image_processing_efficientnet.js
core/vendor/modules/@huggingface/transformers/src/models/efficientnet/modeling_efficientnet.js
core/vendor/modules/@huggingface/transformers/src/models/electra/modeling_electra.js
core/vendor/modules/@huggingface/transformers/src/models/electra/tokenization_electra.js
core/vendor/modules/@huggingface/transformers/src/models/embedding_gemma2/modeling_embedding_gemma2.js
core/vendor/modules/@huggingface/transformers/src/models/embedding_gemma2/processing_embedding_gemma2.js
core/vendor/modules/@huggingface/transformers/src/models/embedding_gemma2/video_processing_embedding_gemma2.js
core/vendor/modules/@huggingface/transformers/src/models/encodec/feature_extraction_encodec.js
core/vendor/modules/@huggingface/transformers/src/models/ernie4_5/modeling_ernie4_5.js
core/vendor/modules/@huggingface/transformers/src/models/esm/modeling_esm.js
core/vendor/modules/@huggingface/transformers/src/models/esm/tokenization_esm.js
core/vendor/modules/@huggingface/transformers/src/models/eurobert/modeling_eurobert.js
core/vendor/modules/@huggingface/transformers/src/models/exaone/modeling_exaone.js
core/vendor/modules/@huggingface/transformers/src/models/falcon_h1/modeling_falcon_h1.js
core/vendor/modules/@huggingface/transformers/src/models/falcon/modeling_falcon.js
core/vendor/modules/@huggingface/transformers/src/models/falcon/tokenization_falcon.js
core/vendor/modules/@huggingface/transformers/src/models/fastvit/modeling_fastvit.js
core/vendor/modules/@huggingface/transformers/src/models/feature_extractors.js
core/vendor/modules/@huggingface/transformers/src/models/florence2/modeling_florence2.js
core/vendor/modules/@huggingface/transformers/src/models/florence2/processing_florence2.js
core/vendor/modules/@huggingface/transformers/src/models/gemma/modeling_gemma.js
core/vendor/modules/@huggingface/transformers/src/models/gemma/tokenization_gemma.js
core/vendor/modules/@huggingface/transformers/src/models/gemma2/modeling_gemma2.js
core/vendor/modules/@huggingface/transformers/src/models/gemma3/image_processing_gemma3.js
core/vendor/modules/@huggingface/transformers/src/models/gemma3/modeling_gemma3.js
core/vendor/modules/@huggingface/transformers/src/models/gemma3/processing_gemma3.js
core/vendor/modules/@huggingface/transformers/src/models/gemma3n/feature_extraction_gemma3n.js
core/vendor/modules/@huggingface/transformers/src/models/gemma3n/modeling_gemma3n.js
core/vendor/modules/@huggingface/transformers/src/models/gemma3n/processing_gemma3n.js
core/vendor/modules/@huggingface/transformers/src/models/gemma4/feature_extraction_gemma4.js
core/vendor/modules/@huggingface/transformers/src/models/gemma4/image_processing_gemma4.js
core/vendor/modules/@huggingface/transformers/src/models/gemma4/modeling_gemma4.js
core/vendor/modules/@huggingface/transformers/src/models/gemma4/processing_gemma4.js
core/vendor/modules/@huggingface/transformers/src/models/glm_moe_dsa/modeling_glm_moe_dsa.js
core/vendor/modules/@huggingface/transformers/src/models/glm_ocr/modeling_glm_ocr.js
core/vendor/modules/@huggingface/transformers/src/models/glm/modeling_glm.js
core/vendor/modules/@huggingface/transformers/src/models/glm46v/image_processing_glm46v.js
core/vendor/modules/@huggingface/transformers/src/models/glm46v/processing_glm46v.js
core/vendor/modules/@huggingface/transformers/src/models/glpn/image_processing_glpn.js
core/vendor/modules/@huggingface/transformers/src/models/glpn/modeling_glpn.js
core/vendor/modules/@huggingface/transformers/src/models/gpt_bigcode/modeling_gpt_bigcode.js
core/vendor/modules/@huggingface/transformers/src/models/gpt_neo/modeling_gpt_neo.js
core/vendor/modules/@huggingface/transformers/src/models/gpt_neox/modeling_gpt_neox.js
core/vendor/modules/@huggingface/transformers/src/models/gpt_neox/tokenization_gpt_neox.js
core/vendor/modules/@huggingface/transformers/src/models/gpt_oss/modeling_gpt_oss.js
core/vendor/modules/@huggingface/transformers/src/models/gpt2/modeling_gpt2.js
core/vendor/modules/@huggingface/transformers/src/models/gpt2/tokenization_gpt2.js
core/vendor/modules/@huggingface/transformers/src/models/gptj/modeling_gptj.js
core/vendor/modules/@huggingface/transformers/src/models/granite_speech/feature_extraction_granite_speech.js
core/vendor/modules/@huggingface/transformers/src/models/granite_speech/modeling_granite_speech.js
core/vendor/modules/@huggingface/transformers/src/models/granite_speech/processing_granite_speech.js
core/vendor/modules/@huggingface/transformers/src/models/granite/modeling_granite.js
core/vendor/modules/@huggingface/transformers/src/models/granitemoehybrid/modeling_granitemoehybrid.js
core/vendor/modules/@huggingface/transformers/src/models/grounding_dino/image_processing_grounding_dino.js
core/vendor/modules/@huggingface/transformers/src/models/grounding_dino/modeling_grounding_dino.js
core/vendor/modules/@huggingface/transformers/src/models/grounding_dino/processing_grounding_dino.js
core/vendor/modules/@huggingface/transformers/src/models/groupvit/modeling_groupvit.js
core/vendor/modules/@huggingface/transformers/src/models/helium/modeling_helium.js
core/vendor/modules/@huggingface/transformers/src/models/herbert/tokenization_herbert.js
core/vendor/modules/@huggingface/transformers/src/models/hiera/modeling_hiera.js
core/vendor/modules/@huggingface/transformers/src/models/hrm_text/modeling_hrm_text.js
core/vendor/modules/@huggingface/transformers/src/models/hubert/modeling_hubert.js
core/vendor/modules/@huggingface/transformers/src/models/hunyuan_v1_dense/modeling_hunyuan_v1_dense.js
core/vendor/modules/@huggingface/transformers/src/models/idefics3/image_processing_idefics3.js
core/vendor/modules/@huggingface/transformers/src/models/idefics3/modeling_idefics3.js
core/vendor/modules/@huggingface/transformers/src/models/idefics3/processing_idefics3.js
core/vendor/modules/@huggingface/transformers/src/models/ijepa/modeling_ijepa.js
core/vendor/modules/@huggingface/transformers/src/models/image_processors.js
core/vendor/modules/@huggingface/transformers/src/models/jais/modeling_jais.js
core/vendor/modules/@huggingface/transformers/src/models/janus/image_processing_janus.js
core/vendor/modules/@huggingface/transformers/src/models/janus/processing_janus.js
core/vendor/modules/@huggingface/transformers/src/models/jina_clip/image_processing_jina_clip.js
core/vendor/modules/@huggingface/transformers/src/models/jina_clip/modeling_jina_clip.js
core/vendor/modules/@huggingface/transformers/src/models/jina_clip/processing_jina_clip.js
core/vendor/modules/@huggingface/transformers/src/models/lfm2_moe/modeling_lfm2_moe.js
core/vendor/modules/@huggingface/transformers/src/models/lfm2_vl/image_processing_lfm2_vl.js
core/vendor/modules/@huggingface/transformers/src/models/lfm2_vl/modeling_lfm2_vl.js
core/vendor/modules/@huggingface/transformers/src/models/lfm2_vl/processing_lfm2_vl.js
core/vendor/modules/@huggingface/transformers/src/models/lfm2/modeling_lfm2.js
core/vendor/modules/@huggingface/transformers/src/models/lfm3_vl/image_processing_lfm3_vl.js
core/vendor/modules/@huggingface/transformers/src/models/lfm3_vl/modeling_lfm3_vl.js
core/vendor/modules/@huggingface/transformers/src/models/lfm3_vl/processing_lfm3_vl.js
core/vendor/modules/@huggingface/transformers/src/models/lfm3/modeling_lfm3.js
core/vendor/modules/@huggingface/transformers/src/models/lighton_ocr/modeling_lighton_ocr.js
core/vendor/modules/@huggingface/transformers/src/models/llama/modeling_llama.js
core/vendor/modules/@huggingface/transformers/src/models/llama/tokenization_llama.js
core/vendor/modules/@huggingface/transformers/src/models/llama4/modeling_llama4.js
core/vendor/modules/@huggingface/transformers/src/models/llava_onevision/image_processing_llava_onevision.js
core/vendor/modules/@huggingface/transformers/src/models/llava_onevision/modeling_llava_onevision.js
core/vendor/modules/@huggingface/transformers/src/models/llava/modeling_llava.js
core/vendor/modules/@huggingface/transformers/src/models/llava/processing_llava.js
core/vendor/modules/@huggingface/transformers/src/models/longt5/modeling_longt5.js
core/vendor/modules/@huggingface/transformers/src/models/m2m_100/modeling_m2m_100.js
core/vendor/modules/@huggingface/transformers/src/models/m2m_100/tokenization_m2m_100.js
core/vendor/modules/@huggingface/transformers/src/models/marian/modeling_marian.js
core/vendor/modules/@huggingface/transformers/src/models/marian/tokenization_marian.js
core/vendor/modules/@huggingface/transformers/src/models/mask2former/image_processing_mask2former.js
core/vendor/modules/@huggingface/transformers/src/models/maskformer/image_processing_maskformer.js
core/vendor/modules/@huggingface/transformers/src/models/maskformer/modeling_maskformer.js
core/vendor/modules/@huggingface/transformers/src/models/mbart/modeling_mbart.js
core/vendor/modules/@huggingface/transformers/src/models/mbart/tokenization_mbart.js
core/vendor/modules/@huggingface/transformers/src/models/mbart50/tokenization_mbart50.js
core/vendor/modules/@huggingface/transformers/src/models/metric3d/modeling_metric3d.js
core/vendor/modules/@huggingface/transformers/src/models/metric3dv2/modeling_metric3dv2.js
core/vendor/modules/@huggingface/transformers/src/models/mgp_str/modeling_mgp_str.js
core/vendor/modules/@huggingface/transformers/src/models/mgp_str/processing_mgp_str.js
core/vendor/modules/@huggingface/transformers/src/models/mgp_str/tokenization_mgp_str.js
core/vendor/modules/@huggingface/transformers/src/models/mimi/modeling_mimi.js
core/vendor/modules/@huggingface/transformers/src/models/ministral/modeling_ministral.js
core/vendor/modules/@huggingface/transformers/src/models/ministral3/modeling_ministral3.js
core/vendor/modules/@huggingface/transformers/src/models/mistral/modeling_mistral.js
core/vendor/modules/@huggingface/transformers/src/models/mistral3/modeling_mistral3.js
core/vendor/modules/@huggingface/transformers/src/models/mistral4/modeling_mistral4.js
core/vendor/modules/@huggingface/transformers/src/models/mobilebert/modeling_mobilebert.js
core/vendor/modules/@huggingface/transformers/src/models/mobilebert/tokenization_mobilebert.js
core/vendor/modules/@huggingface/transformers/src/models/mobilellm/modeling_mobilellm.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v1/image_processing_mobilenet_v1.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v1/modeling_mobilenet_v1.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v2/image_processing_mobilenet_v2.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v2/modeling_mobilenet_v2.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v3/image_processing_mobilenet_v3.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v3/modeling_mobilenet_v3.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v4/image_processing_mobilenet_v4.js
core/vendor/modules/@huggingface/transformers/src/models/mobilenet_v4/modeling_mobilenet_v4.js
core/vendor/modules/@huggingface/transformers/src/models/mobilevit/image_processing_mobilevit.js
core/vendor/modules/@huggingface/transformers/src/models/mobilevit/modeling_mobilevit.js
core/vendor/modules/@huggingface/transformers/src/models/mobilevitv2/modeling_mobilevitv2.js
core/vendor/modules/@huggingface/transformers/src/models/modeling_outputs.js
core/vendor/modules/@huggingface/transformers/src/models/modeling_utils.js
core/vendor/modules/@huggingface/transformers/src/models/models.js
core/vendor/modules/@huggingface/transformers/src/models/modernbert_decoder/modeling_modernbert_decoder.js
core/vendor/modules/@huggingface/transformers/src/models/modernbert/modeling_modernbert.js
core/vendor/modules/@huggingface/transformers/src/models/moonshine/feature_extraction_moonshine.js
core/vendor/modules/@huggingface/transformers/src/models/moonshine/modeling_moonshine.js
core/vendor/modules/@huggingface/transformers/src/models/moonshine/processing_moonshine.js
core/vendor/modules/@huggingface/transformers/src/models/mpnet/modeling_mpnet.js
core/vendor/modules/@huggingface/transformers/src/models/mpnet/tokenization_mpnet.js
core/vendor/modules/@huggingface/transformers/src/models/mpt/modeling_mpt.js
core/vendor/modules/@huggingface/transformers/src/models/mt5/modeling_mt5.js
core/vendor/modules/@huggingface/transformers/src/models/multi_modality/modeling_multi_modality.js
core/vendor/modules/@huggingface/transformers/src/models/musicgen/modeling_musicgen.js
core/vendor/modules/@huggingface/transformers/src/models/nanochat/modeling_nanochat.js
core/vendor/modules/@huggingface/transformers/src/models/nemotron_h/modeling_nemotron_h.js
core/vendor/modules/@huggingface/transformers/src/models/neobert/modeling_neobert.js
core/vendor/modules/@huggingface/transformers/src/models/nllb/tokenization_nllb.js
core/vendor/modules/@huggingface/transformers/src/models/nomic_bert/modeling_nomic_bert.js
core/vendor/modules/@huggingface/transformers/src/models/nougat/image_processing_nougat.js
core/vendor/modules/@huggingface/transformers/src/models/nougat/tokenization_nougat.js
core/vendor/modules/@huggingface/transformers/src/models/olmo_hybrid/modeling_olmo_hybrid.js
core/vendor/modules/@huggingface/transformers/src/models/olmo/modeling_olmo.js
core/vendor/modules/@huggingface/transformers/src/models/olmo2/modeling_olmo2.js
core/vendor/modules/@huggingface/transformers/src/models/olmo3/modeling_olmo3.js
core/vendor/modules/@huggingface/transformers/src/models/openai_privacy_filter/modeling_openai_privacy_filter.js
core/vendor/modules/@huggingface/transformers/src/models/openelm/modeling_openelm.js
core/vendor/modules/@huggingface/transformers/src/models/opt/modeling_opt.js
core/vendor/modules/@huggingface/transformers/src/models/owlv2/image_processing_owlv2.js
core/vendor/modules/@huggingface/transformers/src/models/owlv2/modeling_owlv2.js
core/vendor/modules/@huggingface/transformers/src/models/owlvit/image_processing_owlvit.js
core/vendor/modules/@huggingface/transformers/src/models/owlvit/modeling_owlvit.js
core/vendor/modules/@huggingface/transformers/src/models/owlvit/processing_owlvit.js
core/vendor/modules/@huggingface/transformers/src/models/paligemma/modeling_paligemma.js
core/vendor/modules/@huggingface/transformers/src/models/paligemma/processing_paligemma.js
core/vendor/modules/@huggingface/transformers/src/models/parakeet/feature_extraction_parakeet.js
core/vendor/modules/@huggingface/transformers/src/models/parakeet/modeling_parakeet.js
core/vendor/modules/@huggingface/transformers/src/models/patchtsmixer/modeling_patchtsmixer.js
core/vendor/modules/@huggingface/transformers/src/models/patchtst/modeling_patchtst.js
core/vendor/modules/@huggingface/transformers/src/models/phi/modeling_phi.js
core/vendor/modules/@huggingface/transformers/src/models/phi3_v/image_processing_phi3_v.js
core/vendor/modules/@huggingface/transformers/src/models/phi3_v/modeling_phi3_v.js
core/vendor/modules/@huggingface/transformers/src/models/phi3_v/processing_phi3_v.js
core/vendor/modules/@huggingface/transformers/src/models/phi3/modeling_phi3.js
core/vendor/modules/@huggingface/transformers/src/models/pixtral/image_processing_pixtral.js
core/vendor/modules/@huggingface/transformers/src/models/pixtral/processing_pixtral.js
core/vendor/modules/@huggingface/transformers/src/models/processors.js
core/vendor/modules/@huggingface/transformers/src/models/pvt/image_processing_pvt.js
core/vendor/modules/@huggingface/transformers/src/models/pvt/modeling_pvt.js
core/vendor/modules/@huggingface/transformers/src/models/pyannote/feature_extraction_pyannote.js
core/vendor/modules/@huggingface/transformers/src/models/pyannote/modeling_pyannote.js
core/vendor/modules/@huggingface/transformers/src/models/pyannote/processing_pyannote.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2_5_vl/modeling_qwen2_5_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2_5_vl/processing_qwen2_5_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2_moe/modeling_qwen2_moe.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2_vl/image_processing_qwen2_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2_vl/modeling_qwen2_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2_vl/processing_qwen2_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2/modeling_qwen2.js
core/vendor/modules/@huggingface/transformers/src/models/qwen2/tokenization_qwen2.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_5_moe/modeling_qwen3_5_moe.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_5/modeling_qwen3_5.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_moe/modeling_qwen3_moe.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_next/modeling_qwen3_next.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_vl_moe/modeling_qwen3_vl_moe.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_vl/modeling_qwen3_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3_vl/processing_qwen3_vl.js
core/vendor/modules/@huggingface/transformers/src/models/qwen3/modeling_qwen3.js
core/vendor/modules/@huggingface/transformers/src/models/registry.js
core/vendor/modules/@huggingface/transformers/src/models/resnet/modeling_resnet.js
core/vendor/modules/@huggingface/transformers/src/models/rf_detr/modeling_rf_detr.js
core/vendor/modules/@huggingface/transformers/src/models/roberta/modeling_roberta.js
core/vendor/modules/@huggingface/transformers/src/models/roberta/tokenization_roberta.js
core/vendor/modules/@huggingface/transformers/src/models/roformer/modeling_roformer.js
core/vendor/modules/@huggingface/transformers/src/models/roformer/tokenization_roformer.js
core/vendor/modules/@huggingface/transformers/src/models/rt_detr_v2/modeling_rt_detr_v2.js
core/vendor/modules/@huggingface/transformers/src/models/rt_detr/image_processing_rt_detr.js
core/vendor/modules/@huggingface/transformers/src/models/rt_detr/modeling_rt_detr.js
core/vendor/modules/@huggingface/transformers/src/models/sam/image_processing_sam.js
core/vendor/modules/@huggingface/transformers/src/models/sam/modeling_sam.js
core/vendor/modules/@huggingface/transformers/src/models/sam/processing_sam.js
core/vendor/modules/@huggingface/transformers/src/models/sam2/image_processing_sam2.js
core/vendor/modules/@huggingface/transformers/src/models/sam2/modeling_sam2.js
core/vendor/modules/@huggingface/transformers/src/models/sam2/processing_sam2.js
core/vendor/modules/@huggingface/transformers/src/models/sam3/image_processing_sam3.js
core/vendor/modules/@huggingface/transformers/src/models/sapiens/image_processing_sapiens.js
core/vendor/modules/@huggingface/transformers/src/models/sapiens/modeling_sapiens.js
core/vendor/modules/@huggingface/transformers/src/models/seamless_m4t/feature_extraction_seamless_m4t.js
core/vendor/modules/@huggingface/transformers/src/models/segformer/image_processing_segformer.js
core/vendor/modules/@huggingface/transformers/src/models/segformer/modeling_segformer.js
core/vendor/modules/@huggingface/transformers/src/models/session_config.js
core/vendor/modules/@huggingface/transformers/src/models/session.js
core/vendor/modules/@huggingface/transformers/src/models/siglip/image_processing_siglip.js
core/vendor/modules/@huggingface/transformers/src/models/siglip/modeling_siglip.js
core/vendor/modules/@huggingface/transformers/src/models/siglip/tokenization_siglip.js
core/vendor/modules/@huggingface/transformers/src/models/smollm3/modeling_smollm3.js
core/vendor/modules/@huggingface/transformers/src/models/smolvlm/image_processing_smolvlm.js
core/vendor/modules/@huggingface/transformers/src/models/smolvlm/modeling_smolvlm.js
core/vendor/modules/@huggingface/transformers/src/models/smolvlm/processing_smolvlm.js
core/vendor/modules/@huggingface/transformers/src/models/snac/feature_extraction_snac.js
core/vendor/modules/@huggingface/transformers/src/models/snac/modeling_snac.js
core/vendor/modules/@huggingface/transformers/src/models/solar_open/modeling_solar_open.js
core/vendor/modules/@huggingface/transformers/src/models/speecht5/feature_extraction_speecht5.js
core/vendor/modules/@huggingface/transformers/src/models/speecht5/modeling_speecht5.js
core/vendor/modules/@huggingface/transformers/src/models/speecht5/processing_speecht5.js
core/vendor/modules/@huggingface/transformers/src/models/speecht5/tokenization_speecht5.js
core/vendor/modules/@huggingface/transformers/src/models/squeezebert/modeling_squeezebert.js
core/vendor/modules/@huggingface/transformers/src/models/squeezebert/tokenization_squeezebert.js
core/vendor/modules/@huggingface/transformers/src/models/stablelm/modeling_stablelm.js
core/vendor/modules/@huggingface/transformers/src/models/starcoder2/modeling_starcoder2.js
core/vendor/modules/@huggingface/transformers/src/models/style_text_to_speech_2/modeling_style_text_to_speech_2.js
core/vendor/modules/@huggingface/transformers/src/models/supertonic/modeling_supertonic.js
core/vendor/modules/@huggingface/transformers/src/models/swin/modeling_swin.js
core/vendor/modules/@huggingface/transformers/src/models/swin2sr/image_processing_swin2sr.js
core/vendor/modules/@huggingface/transformers/src/models/swin2sr/modeling_swin2sr.js
core/vendor/modules/@huggingface/transformers/src/models/t5/modeling_t5.js
core/vendor/modules/@huggingface/transformers/src/models/t5/tokenization_t5.js
core/vendor/modules/@huggingface/transformers/src/models/table_transformer/modeling_table_transformer.js
core/vendor/modules/@huggingface/transformers/src/models/tokenizers.js
core/vendor/modules/@huggingface/transformers/src/models/trocr/modeling_trocr.js
core/vendor/modules/@huggingface/transformers/src/models/ultravox/modeling_ultravox.js
core/vendor/modules/@huggingface/transformers/src/models/ultravox/processing_ultravox.js
core/vendor/modules/@huggingface/transformers/src/models/unispeech_sat/modeling_unispeech_sat.js
core/vendor/modules/@huggingface/transformers/src/models/unispeech/modeling_unispeech.js
core/vendor/modules/@huggingface/transformers/src/models/vaultgemma/modeling_vaultgemma.js
core/vendor/modules/@huggingface/transformers/src/models/vision_encoder_decoder/modeling_vision_encoder_decoder.js
core/vendor/modules/@huggingface/transformers/src/models/vit_mae/modeling_vit_mae.js
core/vendor/modules/@huggingface/transformers/src/models/vit_msn/modeling_vit_msn.js
core/vendor/modules/@huggingface/transformers/src/models/vit/image_processing_vit.js
core/vendor/modules/@huggingface/transformers/src/models/vit/modeling_vit.js
core/vendor/modules/@huggingface/transformers/src/models/vitmatte/image_processing_vitmatte.js
core/vendor/modules/@huggingface/transformers/src/models/vitmatte/modeling_vitmatte.js
core/vendor/modules/@huggingface/transformers/src/models/vitpose/image_processing_vitpose.js
core/vendor/modules/@huggingface/transformers/src/models/vitpose/modeling_vitpose.js
core/vendor/modules/@huggingface/transformers/src/models/vits/modeling_vits.js
core/vendor/modules/@huggingface/transformers/src/models/vits/tokenization_vits.js
core/vendor/modules/@huggingface/transformers/src/models/voxtral_realtime/feature_extraction_voxtral_realtime.js
core/vendor/modules/@huggingface/transformers/src/models/voxtral_realtime/modeling_voxtral_realtime.js
core/vendor/modules/@huggingface/transformers/src/models/voxtral_realtime/processing_voxtral_realtime.js
core/vendor/modules/@huggingface/transformers/src/models/voxtral/modeling_voxtral.js
core/vendor/modules/@huggingface/transformers/src/models/voxtral/processing_voxtral.js
core/vendor/modules/@huggingface/transformers/src/models/wav2vec2_bert/modeling_wav2vec2_bert.js
core/vendor/modules/@huggingface/transformers/src/models/wav2vec2_with_lm/processing_wav2vec2_with_lm.js
core/vendor/modules/@huggingface/transformers/src/models/wav2vec2/feature_extraction_wav2vec2.js
core/vendor/modules/@huggingface/transformers/src/models/wav2vec2/modeling_wav2vec2.js
core/vendor/modules/@huggingface/transformers/src/models/wav2vec2/processing_wav2vec2.js
core/vendor/modules/@huggingface/transformers/src/models/wav2vec2/tokenization_wav2vec2.js
core/vendor/modules/@huggingface/transformers/src/models/wavlm/modeling_wavlm.js
core/vendor/modules/@huggingface/transformers/src/models/wespeaker_resnet/modeling_wespeaker_resnet.js
core/vendor/modules/@huggingface/transformers/src/models/wespeaker/feature_extraction_wespeaker.js
core/vendor/modules/@huggingface/transformers/src/models/whisper/common_whisper.js
core/vendor/modules/@huggingface/transformers/src/models/whisper/feature_extraction_whisper.js
core/vendor/modules/@huggingface/transformers/src/models/whisper/generation_whisper.js
core/vendor/modules/@huggingface/transformers/src/models/whisper/modeling_whisper.js
core/vendor/modules/@huggingface/transformers/src/models/whisper/processing_whisper.js
core/vendor/modules/@huggingface/transformers/src/models/whisper/tokenization_whisper.js
core/vendor/modules/@huggingface/transformers/src/models/xlm_roberta/modeling_xlm_roberta.js
core/vendor/modules/@huggingface/transformers/src/models/xlm_roberta/tokenization_xlm_roberta.js
core/vendor/modules/@huggingface/transformers/src/models/xlm/modeling_xlm.js
core/vendor/modules/@huggingface/transformers/src/models/xlm/tokenization_xlm.js
core/vendor/modules/@huggingface/transformers/src/models/yolos/image_processing_yolos.js
core/vendor/modules/@huggingface/transformers/src/models/yolos/modeling_yolos.js
core/vendor/modules/@huggingface/transformers/src/models/youtu/modeling_youtu.js
core/vendor/modules/@huggingface/transformers/src/models/zaya/modeling_zaya.js
core/vendor/modules/@huggingface/transformers/src/ops/registry.js
core/vendor/modules/@huggingface/transformers/src/pipelines.js
core/vendor/modules/@huggingface/transformers/src/pipelines/_base.js
core/vendor/modules/@huggingface/transformers/src/pipelines/audio-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/automatic-speech-recognition.js
core/vendor/modules/@huggingface/transformers/src/pipelines/background-removal.js
core/vendor/modules/@huggingface/transformers/src/pipelines/depth-estimation.js
core/vendor/modules/@huggingface/transformers/src/pipelines/document-question-answering.js
core/vendor/modules/@huggingface/transformers/src/pipelines/feature-extraction.js
core/vendor/modules/@huggingface/transformers/src/pipelines/fill-mask.js
core/vendor/modules/@huggingface/transformers/src/pipelines/image-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/image-feature-extraction.js
core/vendor/modules/@huggingface/transformers/src/pipelines/image-segmentation.js
core/vendor/modules/@huggingface/transformers/src/pipelines/image-to-image.js
core/vendor/modules/@huggingface/transformers/src/pipelines/image-to-text.js
core/vendor/modules/@huggingface/transformers/src/pipelines/index.js
core/vendor/modules/@huggingface/transformers/src/pipelines/object-detection.js
core/vendor/modules/@huggingface/transformers/src/pipelines/question-answering.js
core/vendor/modules/@huggingface/transformers/src/pipelines/summarization.js
core/vendor/modules/@huggingface/transformers/src/pipelines/text-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/text-generation.js
core/vendor/modules/@huggingface/transformers/src/pipelines/text-to-audio.js
core/vendor/modules/@huggingface/transformers/src/pipelines/text2text-generation.js
core/vendor/modules/@huggingface/transformers/src/pipelines/token-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/translation.js
core/vendor/modules/@huggingface/transformers/src/pipelines/zero-shot-audio-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/zero-shot-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/zero-shot-image-classification.js
core/vendor/modules/@huggingface/transformers/src/pipelines/zero-shot-object-detection.js
core/vendor/modules/@huggingface/transformers/src/processing_utils.js
core/vendor/modules/@huggingface/transformers/src/tokenization_utils.js
core/vendor/modules/@huggingface/transformers/src/transformers.js
core/vendor/modules/@huggingface/transformers/src/utils/audio.js
core/vendor/modules/@huggingface/transformers/src/utils/cache.js
core/vendor/modules/@huggingface/transformers/src/utils/cache/cross-origin-storage.d.ts
core/vendor/modules/@huggingface/transformers/src/utils/cache/CrossOriginStorageCache.js
core/vendor/modules/@huggingface/transformers/src/utils/cache/FileCache.js
core/vendor/modules/@huggingface/transformers/src/utils/constants.js
core/vendor/modules/@huggingface/transformers/src/utils/core.js
core/vendor/modules/@huggingface/transformers/src/utils/devices.js
core/vendor/modules/@huggingface/transformers/src/utils/dtypes.js
core/vendor/modules/@huggingface/transformers/src/utils/generic.js
core/vendor/modules/@huggingface/transformers/src/utils/hub.js
core/vendor/modules/@huggingface/transformers/src/utils/hub/constants.js
core/vendor/modules/@huggingface/transformers/src/utils/hub/FileResponse.js
core/vendor/modules/@huggingface/transformers/src/utils/hub/utils.js
core/vendor/modules/@huggingface/transformers/src/utils/image.js
core/vendor/modules/@huggingface/transformers/src/utils/io.js
core/vendor/modules/@huggingface/transformers/src/utils/logger.js
core/vendor/modules/@huggingface/transformers/src/utils/lru_cache.js
core/vendor/modules/@huggingface/transformers/src/utils/maths.js
core/vendor/modules/@huggingface/transformers/src/utils/memoize_promise.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/clear_cache.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_available_dtypes.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_file_metadata.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_files.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_model_files.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_pipeline_files.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_processor_files.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/get_tokenizer_files.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/is_cached.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/ModelRegistry.js
core/vendor/modules/@huggingface/transformers/src/utils/model_registry/resolve_model_type.js
core/vendor/modules/@huggingface/transformers/src/utils/model-loader.js
core/vendor/modules/@huggingface/transformers/src/utils/random.js
core/vendor/modules/@huggingface/transformers/src/utils/tensor.js
core/vendor/modules/@huggingface/transformers/src/utils/video.js
extensions/cli/eslint.config.mjs
extensions/cli/src/commands/serve.auth.test.ts
extensions/cli/src/commands/serve.auth.ts
extensions/cli/src/e2e/serve-auth.test.ts
extensions/cli/src/i18n.test.ts
extensions/cli/src/i18n.ts
extensions/cli/src/silence-dotenv.ts
extensions/cli/src/util/chatCompletionTools.ts
extensions/cli/src/util/localBlocks.test.ts
extensions/cli/src/util/localBlocks.ts
extensions/vscode/eslint.config.mjs
extensions/vscode/manual-testing/README.md
extensions/vscode/NOTICE.txt
extensions/vscode/scripts/install-node-module.js
extensions/vscode/src/util/errors.ts
extensions/vscode/src/util/settingsKeys.ts
extensions/vscode/src/util/vscode.vitest.ts
FORK_CHANGES.md
gui/eslint.config.mjs
gui/src/components/console/ResultGroup.test.tsx
gui/src/components/console/Start.test.tsx
gui/src/components/Layout.test.tsx
gui/src/components/mainInput/ContextStatus.test.tsx
gui/src/components/mainInput/InputToolbar/ReasoningEffortSelect.tsx
gui/src/components/mainInput/TipTapEditor/extensions/PlainTextPaste.test.ts
gui/src/components/mainInput/TipTapEditor/extensions/PlainTextPaste.ts
gui/src/components/mainInput/util/handleMetaKeyIssues.test.ts
gui/src/components/StepContainer/ResponseActions.test.tsx
gui/src/components/StyledMarkdownPreview/markdownPipeline.test.tsx
gui/src/components/StyledMarkdownPreview/markdownPlugins.ts
gui/src/components/StyledMarkdownPreview/MermaidBlock.test.tsx
gui/src/components/StyledMarkdownPreview/toolFilenameLink.test.tsx
gui/src/components/StyledMarkdownPreview/utils/markdownBlock.ts
gui/src/components/TabBar/TabBar.test.tsx
gui/src/components/ThinkingSpinner.tsx
gui/src/components/UnifiedTerminal/terminalStatus.ts
gui/src/hooks/useConfigNavigation.ts
gui/src/hooks/useLLMLog.test.ts
gui/src/hooks/useNavigationListener.test.tsx
gui/src/hooks/usePanelResize.ts
gui/src/hooks/useThrottledValue.test.ts
gui/src/hooks/useThrottledValue.ts
gui/src/pages/ChatConfigKeepAlive.tsx
gui/src/pages/config/configPanel.test.tsx
gui/src/pages/config/configPanelOpenState.test.ts
gui/src/pages/config/configPanelState.ts
gui/src/pages/config/sections/IndexingSettingsSection.test.ts
gui/src/pages/gui/chat-tests/ChatConfigPanel.test.tsx
gui/src/pages/gui/chat-tests/ChatInputKeyboard.test.tsx
gui/src/pages/gui/historyItemSize.test.ts
gui/src/pages/gui/historyItemSize.ts
gui/src/pages/gui/historySidebar.ts
gui/src/pages/gui/ToolCallDiv/ToolCallStatusMessage.test.tsx
gui/src/redux/thunks/autoCompaction.test.ts
gui/src/redux/thunks/continueAssistantTurn.test.ts
gui/src/redux/thunks/continueAssistantTurn.ts
gui/src/redux/thunks/editToolSessionTitle.test.ts
gui/src/redux/thunks/saveCurrentSessionTitle.test.ts
gui/src/redux/thunks/streamNormalInput.test.ts
gui/src/redux/thunks/updateFileSymbols.test.ts
gui/src/util/clientTools/editToolQueue.test.ts
gui/src/util/clientTools/editToolQueue.ts
gui/src/util/compactionCutoff.test.ts
gui/src/util/compactionCutoff.ts
gui/src/util/errors.ts
gui/src/util/webviewState.ts
packages/config-yaml/vitest.config.ts
packages/continue-sdk/typescript/.gitignore
packages/continue-sdk/typescript/api/package-lock.json
packages/continue-sdk/typescript/scripts/postbuild.mjs
packages/continue-sdk/typescript/vitest.config.ts
packages/openai-adapters/src/apis/Gemini.vitest.ts
scripts/fork-copyright-header.mjs
scripts/fork-notice.mjs
```

## 削除したファイル（ディレクトリ単位に集約）

```text
./ (6)
.claude/skills/docs-style/
.continue/
.continue/agents/ (5)
.continue/checks/ (7)
.continue/prompts/ (4)
.continue/rules/ (24)
.github/ (2)
.github/actions/run-jetbrains-tests/
.github/ISSUE_TEMPLATE/
.github/workflows/ (32)
.idea/ (10)
.idea/codeStyles/ (2)
.idea/jsLinters/
.idea/modules/ (3)
.idea/runConfigurations/ (3)
.idea/scopes/
actions/
actions/general-review/
actions/general-review/scripts/ (2)
binary/ (11)
binary/.idea/
binary/pkgJson/darwin-arm64/
binary/pkgJson/darwin-x64/
binary/pkgJson/linux-arm64/
binary/pkgJson/linux-x64/
binary/pkgJson/win32-arm64/
binary/pkgJson/win32-x64/
binary/src/ (5)
binary/test/
binary/utils/ (3)
core/ (3)
core/context/retrieval/
core/continueServer/stubs/
core/data/ (2)
core/deploy/
core/edit/
core/indexing/ (3)
core/indexing/docs/crawlers/
core/llm/
core/llm/llms/ (65)
core/llm/llms/test-utils/
core/llm/llms/test/
core/llm/templates/ (2)
core/llm/templates/edit/ (2)
core/llm/utils/
core/nextEdit/context/
core/tag-qry/ (16)
core/test/ (4)
core/tools/definitions/ (3)
core/tools/implementations/ (6)
core/util/ (4)
core/vendor/modules/
core/vendor/modules/@xenova/transformers/ (2)
core/vendor/modules/@xenova/transformers/src/ (7)
core/vendor/modules/@xenova/transformers/src/backends/
core/vendor/modules/@xenova/transformers/src/utils/ (8)
core/vendor/modules/@xenova/transformers/types/ (14)
core/vendor/modules/@xenova/transformers/types/backends/ (2)
core/vendor/modules/@xenova/transformers/types/utils/ (16)
docs-site/ (8)
docs-site/app/ (4)
docs-site/app/[[...slug]]/
docs-site/app/components/ (2)
docs-site/components/docs/ (5)
docs-site/components/docs/mdx/ (12)
docs-site/components/ui/ (2)
docs-site/config/
docs-site/lib/ (4)
docs-site/public/
docs-site/public/images/
docs-site/scripts/ (2)
docs/ (15)
docs/autocomplete/
docs/chat/
docs/cli/ (5)
docs/customize/ (7)
docs/customize/deep-dives/ (12)
docs/customize/model-providers/ (2)
docs/customize/model-providers/assets/ (4)
docs/customize/model-providers/more/ (44)
docs/customize/model-providers/top-level/ (13)
docs/customize/model-roles/ (9)
docs/guides/ (25)
docs/ide-extensions/ (2)
docs/ide-extensions/agent/ (6)
docs/ide-extensions/autocomplete/ (6)
docs/ide-extensions/chat/ (5)
docs/ide-extensions/edit/ (5)
docs/ide-extensions/plan/ (2)
docs/images/ (133)
docs/images/assets/images/ (3)
docs/images/changelog/
docs/images/customize/assets/images/ (7)
docs/images/customize/images/ (7)
docs/images/customize/model-roles/assets/images/
docs/images/getting-started/assets/images/ (2)
docs/images/getting-started/images/ (2)
docs/images/guides/assets/images/ (2)
docs/images/guides/images/ (2)
docs/images/hub/ (18)
docs/images/hub/assets/images/ (3)
docs/images/hub/assistants/assets/images/ (4)
docs/images/hub/assistants/images/ (7)
docs/images/hub/blocks/assets/images/ (6)
docs/images/hub/blocks/images/ (22)
docs/images/hub/governance/assets/images/ (3)
docs/images/hub/governance/images/ (6)
docs/images/hub/images/ (4)
docs/images/hub/workflows/images/
docs/images/ide-extensions/agent/assets/images/ (2)
docs/images/ide-extensions/agent/images/ (2)
docs/images/ide-extensions/autocomplete/images/ (2)
docs/images/ide-extensions/edit/assets/images/
docs/images/ide-extensions/edit/images/
docs/images/images/ (2)
docs/logo/ (2)
docs/reference/ (6)
docs/snippets/ (3)
eval/
extensions/cli/ (4)
extensions/cli/.continue/agents/
extensions/cli/.github/
extensions/cli/.github/workflows/
extensions/cli/media/
extensions/cli/spec/
extensions/cli/src/services/
extensions/cli/src/telemetry/ (4)
extensions/cli/src/ui/ (3)
extensions/intellij/ (11)
extensions/intellij/.run/ (11)
extensions/intellij/gradle/wrapper/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/actions/ (5)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/activities/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/auth/ (3)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/autocomplete/ (3)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/browser/ (3)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/constants/ (3)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/continue/ (12)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/continue/file/
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/continue/process/ (4)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/editor/ (10)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/error/
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/license/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/listeners/ (5)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/nextEdit/ (8)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/protocol/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/proxy/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/services/ (3)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/toolWindow/ (2)
extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/utils/ (4)
extensions/intellij/src/main/resources/ (3)
extensions/intellij/src/main/resources/continue_code/
extensions/intellij/src/main/resources/icons/ (3)
extensions/intellij/src/main/resources/META-INF/ (4)
extensions/intellij/src/main/resources/webview/
extensions/intellij/src/test/kotlin/com/github/continuedev/continueintellijextension/
extensions/intellij/src/test/kotlin/com/github/continuedev/continueintellijextension/unit/ (6)
extensions/intellij/src/testIntegration/kotlin/com/github/continuedev/continueintellijextension/
extensions/intellij/src/testIntegration/kotlin/com/github/continuedev/continueintellijextension/test-continue/
extensions/intellij/testdata/rename/ (2)
extensions/vscode/ (4)
extensions/vscode/media/ (4)
extensions/vscode/src/extension/
extensions/vscode/src/util/
extensions/vscode/tag-qry/ (16)
gui/ (2)
gui/public/ (2)
gui/public/logos/ (42)
gui/src/components/ (2)
gui/src/components/ConversationStarters/
gui/src/components/dialogs/
gui/src/components/mainInput/TipTapEditor/
gui/src/components/mainInput/TipTapEditor/extensions/
gui/src/components/ModeSelect/
gui/src/components/OnboardingCard/
gui/src/components/OnboardingCard/components/ (3)
gui/src/components/StepContainer/
gui/src/components/svg/
gui/src/components/ui/ (3)
gui/src/hooks/
gui/src/pages/config/features/indexing/
gui/src/pages/gui/ToolCallDiv/ (2)
gui/src/util/ (2)
manual-testing-sandbox/ (20)
manual-testing-sandbox/calculator_test/ (2)
manual-testing-sandbox/nested-folder/ (3)
manual-testing-sandbox/next-edit/ (22)
media/ (3)
packages/config-yaml/
packages/config-yaml/src/schemas/data/ (2)
packages/config-yaml/src/schemas/data/autocomplete/ (3)
packages/config-yaml/src/schemas/data/chatFeedback/ (3)
packages/config-yaml/src/schemas/data/chatInteraction/ (2)
packages/config-yaml/src/schemas/data/editInteraction/ (2)
packages/config-yaml/src/schemas/data/editOutcome/ (2)
packages/config-yaml/src/schemas/data/nextEditOutcome/ (2)
packages/config-yaml/src/schemas/data/nextEditWithHistory/ (2)
packages/config-yaml/src/schemas/data/quickEdit/ (2)
packages/config-yaml/src/schemas/data/tokensGenerated/ (3)
packages/config-yaml/src/schemas/data/toolUsage/ (2)
packages/continue-sdk/ (8)
packages/continue-sdk/python/
packages/continue-sdk/python/api/ (12)
packages/continue-sdk/python/api/.github/workflows/
packages/continue-sdk/python/api/.openapi-generator/ (2)
packages/continue-sdk/python/api/docs/ (16)
packages/continue-sdk/python/api/openapi_client/ (7)
packages/continue-sdk/python/api/openapi_client/api/ (2)
packages/continue-sdk/python/api/openapi_client/models/ (16)
packages/continue-sdk/python/api/test/ (17)
packages/continue-sdk/typescript/
packages/openai-adapters/
packages/openai-adapters/src/ (4)
packages/openai-adapters/src/apis/ (20)
packages/openai-adapters/src/test/ (5)
skills/
skills/cn-check/
sync/ (2)
sync/.vscode/
sync/src/ (6)
sync/src/db/
sync/src/sync/ (2)
sync/src/utils/
```

## コメントを付与できない変更ファイル

JSON・Markdown・設定ファイルなどはこの一覧による通知で代替しています。

```text
.continue/prompts/migrate-styled-components-to-tailwind.md
.continue/prompts/stale-comments.md
.continue/prompts/update-llm-info.md
.continue/rules/41-enforcing-gui-conventions.md
.continue/rules/42-adding-protocol-messages.md
.continue/rules/43-adding-vscode-commands.md
.continue/skills/bigger-picture-description/SKILL.md
.continue/skills/colors/SKILL.md
.continue/skills/docs-style/SKILL.md
.continue/skills/react-best-practices/SKILL.md
.continue/skills/typescript-coding/SKILL.md
.continue/skills/typescript-testing/SKILL.md
.github/actions/build-vscode-extension/action.yml
.github/actions/run-vscode-e2e-test/action.yml
.github/actions/setup-component/action.yml
.github/actions/setup-packages/action.yml
.github/dependabot.yml
.github/ISSUE_TEMPLATE/bug_report.yml
.github/ISSUE_TEMPLATE/config.yml
.github/workflows/main.yaml
.gitignore
.husky/pre-commit
.node-version
.nvmrc
.prettierignore
.vscode/extensions.json
.vscode/launch.json
.vscode/settings.json
.vscode/tasks.json
AGENTS.md
CODE_OF_CONDUCT.md
CONTRIBUTING.md
core/indexing/README.md
core/nextEdit/README.md
core/package-lock.json
core/package.json
core/tsconfig.json
core/tsconfig.npm.json
extensions/cli/AGENTS.md
extensions/cli/docs/artifact-uploads.md
extensions/cli/docs/storage-sync.md
extensions/cli/package-lock.json
extensions/cli/package.json
extensions/cli/README.md
extensions/cli/spec/config-loading.md
extensions/cli/spec/ctrl-c-behavior.md
extensions/cli/spec/index.md
extensions/cli/spec/mcp.md
extensions/cli/spec/modes.md
extensions/cli/spec/onboarding.md
extensions/cli/spec/permissions.md
extensions/cli/spec/shell-mode.md
extensions/cli/spec/testing-strategies.md
extensions/cli/spec/tty-less-support.md
extensions/cli/spec/tui.md
extensions/cli/spec/wire-format.md
extensions/cli/tsconfig.json
extensions/vscode/.gitignore
extensions/vscode/.vscodeignore
extensions/vscode/config_schema.json
extensions/vscode/continue_tutorial.py
extensions/vscode/CONTRIBUTING.md
extensions/vscode/e2e/get-latest-vsix.sh
extensions/vscode/e2e/test-continue-yaml/config.yaml
extensions/vscode/e2e/test-continue/config.json
extensions/vscode/manual-testing/config.yaml
extensions/vscode/manual-testing/README.md
extensions/vscode/media/icon.png
extensions/vscode/media/sidebar-icon.png
extensions/vscode/NOTICE.txt
extensions/vscode/package-lock.json
extensions/vscode/package.json
extensions/vscode/README.md
extensions/vscode/tsconfig.e2e.json
extensions/vscode/tsconfig.json
extensions/vscode/vsc-extension-quickstart.md
FORK_CHANGES.md
gui/package-lock.json
gui/package.json
gui/public/logos/anthropic.png
gui/public/logos/gemini.png
gui/public/logos/llamacpp.png
gui/public/logos/openai.png
gui/README.md
gui/tsconfig.json
gui/tsconfig.node.json
package-lock.json
package.json
packages/config-types/package-lock.json
packages/config-types/package.json
packages/config-types/tsconfig.json
packages/config-yaml/package-lock.json
packages/config-yaml/package.json
packages/config-yaml/src/__tests__/test-files/invokable-rules.yaml
packages/config-yaml/tsconfig.json
packages/continue-sdk/typescript/.gitignore
packages/continue-sdk/typescript/api/package-lock.json
packages/continue-sdk/typescript/api/package.json
packages/continue-sdk/typescript/api/tsconfig.esm.json
packages/continue-sdk/typescript/api/tsconfig.json
packages/continue-sdk/typescript/package-lock.json
packages/continue-sdk/typescript/package.json
packages/continue-sdk/typescript/tsconfig.json
packages/fetch/package-lock.json
packages/fetch/package.json
packages/fetch/tsconfig.json
packages/llm-info/package-lock.json
packages/llm-info/package.json
packages/llm-info/README.md
packages/llm-info/tsconfig.json
packages/openai-adapters/package-lock.json
packages/openai-adapters/package.json
packages/openai-adapters/README.md
packages/openai-adapters/tsconfig.json
packages/terminal-security/package-lock.json
packages/terminal-security/package.json
packages/terminal-security/tsconfig.json
README.md
scripts/install-dependencies.ps1
scripts/install-dependencies.sh
scripts/oneper
SECURITY.md
worktree-config.yaml
```
