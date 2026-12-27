// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as fs from "node:fs";

import type { ContextMenuConfig } from "core";
import type { CompletionProvider } from "core/autocomplete/CompletionProvider";
import type { ConfigHandler } from "core/config/ConfigHandler";
import type { Core } from "core/core";
import { walkDirAsync } from "core/indexing/walkDir";
import type { NextEditLoggingService } from "core/nextEdit/NextEditLoggingService";
import { EXTENSION_NAME } from "core/util/constants";
import {
  getConfigJsonPath,
  getConfigYamlPath,
  setConfigFilePermissions,
} from "core/util/paths";
import * as vscode from "vscode";
import * as YAML from "yaml";

import { convertJsonToYamlConfig } from "../../../packages/config-yaml/dist";

import {
  getAutocompleteStatusBarDescription,
  getAutocompleteStatusBarTitle,
  getNextEditMenuItems,
  getStatusBarStatus,
  getStatusBarStatusFromQuickPickItemLabel,
  handleNextEditToggle,
  isNextEditToggleLabel,
  quickPickStatusText,
  setupStatusBar,
  StatusBarStatus,
} from "./autocomplete/statusBar";
import type { ContinueConsoleWebviewViewProvider } from "./ContinueConsoleWebviewViewProvider";
import type { ContinueGUIWebviewViewProvider } from "./ContinueGUIWebviewViewProvider";
import { processDiff } from "./diff/processDiff";
import type { VerticalDiffManager } from "./diff/vertical/manager";
import type EditDecorationManager from "./quickEdit/EditDecorationManager";
import type {
  QuickEdit,
  QuickEditShowParams,
} from "./quickEdit/QuickEditQuickPick";
import {
  addCodeToContextFromRange,
  addEntireFileToContext,
  addHighlightedCodeToContext,
} from "./util/addCode";
import type { Battery } from "./util/battery";
import { ContinueSettingKey } from "./util/settingsKeys";
import { getMetaKeyLabel } from "./util/util";
import { openEditorAndRevealRange } from "./util/vscode";
import type { VsCodeIde } from "./VsCodeIde";

let fullScreenPanel: vscode.WebviewPanel | undefined;

function getFullScreenTab() {
  const tabs = vscode.window.tabGroups.all.flatMap((tabGroup) => tabGroup.tabs);
  return tabs.find((tab) =>
    (tab.input as any)?.viewType?.endsWith("schwarzemona.continueGUIView"),
  );
}

function focusGUI() {
  const fullScreenTab = getFullScreenTab();
  if (fullScreenTab) {
    // focus fullscreen
    fullScreenPanel?.reveal();
  } else {
    // focus sidebar
    vscode.commands.executeCommand("schwarzemona.continueGUIView.focus");
    // vscode.commands.executeCommand("workbench.action.focusAuxiliaryBar");
  }
}

function hideGUI() {
  const fullScreenTab = getFullScreenTab();
  if (fullScreenTab) {
    // focus fullscreen
    fullScreenPanel?.dispose();
  } else {
    // focus sidebar
    vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    // vscode.commands.executeCommand("workbench.action.toggleAuxiliaryBar");
  }
}

function openOrToggleConfigPage(sidebar: ContinueGUIWebviewViewProvider) {
  // 設定は会話欄右側のパネルとして表示するため、同じコマンドで開閉を切り替える
  void sidebar.webviewProtocol?.request("navigateTo", {
    path: "/config",
    toggle: true,
  });
}

function waitForSidebarReady(
  sidebar: ContinueGUIWebviewViewProvider,
  timeout: number,
  interval: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const startTime = Date.now();

    const checkReadyState = () => {
      if (sidebar.isReady) {
        resolve(true);
      } else if (Date.now() - startTime >= timeout) {
        resolve(false); // Timed out
      } else {
        setTimeout(checkReadyState, interval);
      }
    };

    checkReadyState();
  });
}

// Copy everything over from extension.ts
const getCommandsMap: (
  ide: VsCodeIde,
  extensionContext: vscode.ExtensionContext,
  sidebar: ContinueGUIWebviewViewProvider,
  consoleView: ContinueConsoleWebviewViewProvider,
  configHandler: ConfigHandler,
  verticalDiffManager: VerticalDiffManager,
  battery: Battery,
  quickEdit: QuickEdit,
  core: Core,
  editDecorationManager: EditDecorationManager,
  // getCommandsMap は起動時に必要な依存を並列に受け取る設計で、引数が 10 個になる。
  // options object へまとめる改修は呼び出し側含め別作業とする。
  // eslint-disable-next-line max-params
) => { [command: string]: (...args: any[]) => any } = (
  ide,
  extensionContext,
  sidebar,
  consoleView,
  configHandler,
  verticalDiffManager,
  battery,
  quickEdit,
  core,
  editDecorationManager,
  // 全コマンドの実装を 1 つの map に並べる設計で 694 行・引数 10 個に達する。
  // コマンド群の分割は別作業とし、閾値超過を明示して許容する。
  // eslint-disable-next-line max-params, max-lines-per-function
) => {
  /**
   * Streams an inline edit to the vertical diff manager.
   *
   * This function retrieves the configuration, determines the appropriate model title,
   * increments the FTC count, and then streams an edit to the
   * vertical diff manager.
   *
   * @param  promptName - The key for the prompt in the context menu configuration.
   * @param  fallbackPrompt - The prompt to use if the configured prompt is not available.
   * @param  [range] - Optional. The range to edit if provided.
   * @returns
   */
  async function streamInlineEdit(
    promptName: keyof ContextMenuConfig,
    fallbackPrompt: string,
    range?: vscode.Range,
  ) {
    const { config } = await configHandler.loadConfig();
    if (!config) {
      throw new Error("設定が読み込まれていません");
    }

    const llm =
      config.selectedModelByRole.edit ?? config.selectedModelByRole.chat;

    if (!llm) {
      throw new Error("編集用またはチャット用のモデルが選択されていません");
    }

    void sidebar.webviewProtocol.request("incrementFtc", undefined);

    await verticalDiffManager.streamEdit({
      input:
        config.experimental?.contextMenuPrompts?.[promptName] ?? fallbackPrompt,
      llm,
      range,
      isApply: false,
    });
  }

  return {
    "continue.acceptDiff": (newFileUri?: string, streamId?: string) => {
      void processDiff(
        "accept",
        sidebar,
        ide,
        core,
        verticalDiffManager,
        newFileUri,
        streamId,
      );
    },

    "continue.rejectDiff": (newFileUri?: string, streamId?: string) => {
      void processDiff(
        "reject",
        sidebar,
        ide,
        core,
        verticalDiffManager,
        newFileUri,
        streamId,
      );
    },
    "continue.acceptVerticalDiffBlock": (fileUri?: string, index?: number) => {
      void verticalDiffManager.acceptRejectVerticalDiffBlock(
        true,
        fileUri,
        index,
      );
    },
    "continue.rejectVerticalDiffBlock": (fileUri?: string, index?: number) => {
      void verticalDiffManager.acceptRejectVerticalDiffBlock(
        false,
        fileUri,
        index,
      );
    },
    "continue.defaultQuickAction": (args: QuickEditShowParams) => {
      vscode.commands.executeCommand("continue.focusEdit", args);
    },
    "continue.customQuickActionSendToChat": (
      prompt: string,
      range: vscode.Range,
    ) => {
      addCodeToContextFromRange(range, sidebar.webviewProtocol, prompt);

      vscode.commands.executeCommand("schwarzemona.continueGUIView.focus");
    },
    "continue.customQuickActionStreamInlineEdit": (
      prompt: string,
      range: vscode.Range,
    ) => {
      void streamInlineEdit("docstring", prompt, range);
    },
    "continue.codebaseForceReIndex": () => {
      core.invoke("index/forceReIndex", undefined);
    },
    "continue.rebuildCodebaseIndex": () => {
      core.invoke("index/forceReIndex", { shouldClearIndexes: true });
    },
    "continue.docsIndex": () => {
      core.invoke("context/indexDocs", { reIndex: false });
    },
    "continue.docsReIndex": () => {
      core.invoke("context/indexDocs", { reIndex: true });
    },
    "continue.focusContinueInput": async () => {
      const isContinueInputFocused = await sidebar.webviewProtocol.request(
        "isContinueInputFocused",
        undefined,
        false,
      );

      // This is a temporary fix—sidebar.webviewProtocol.request is blocking
      // when the GUI hasn't yet been setup and we should instead be
      // immediately throwing an error, or returning a Result object
      focusGUI();
      if (!sidebar.isReady) {
        const isReady = await waitForSidebarReady(sidebar, 5000, 100);
        if (!isReady) {
          return;
        }
      }

      const historyLength = await sidebar.webviewProtocol.request(
        "getWebviewHistoryLength",
        undefined,
        false,
      );

      if (isContinueInputFocused) {
        if (historyLength === 0) {
          hideGUI();
        } else {
          void sidebar.webviewProtocol?.request(
            "focusContinueInputWithNewSession",
            undefined,
            false,
          );
        }
      } else {
        focusGUI();
        void sidebar.webviewProtocol?.request(
          "focusContinueInputWithNewSession",
          undefined,
          false,
        );
        addHighlightedCodeToContext(sidebar.webviewProtocol);
      }
    },
    "continue.focusContinueInputWithoutClear": async () => {
      const isContinueInputFocused = await sidebar.webviewProtocol.request(
        "isContinueInputFocused",
        undefined,
        false,
      );

      // This is a temporary fix—sidebar.webviewProtocol.request is blocking
      // when the GUI hasn't yet been setup and we should instead be
      // immediately throwing an error, or returning a Result object
      focusGUI();
      if (!sidebar.isReady) {
        const isReady = await waitForSidebarReady(sidebar, 5000, 100);
        if (!isReady) {
          return;
        }
      }

      if (isContinueInputFocused) {
        hideGUI();
      } else {
        focusGUI();

        void sidebar.webviewProtocol?.request(
          "focusContinueInputWithoutClear",
          undefined,
        );

        addHighlightedCodeToContext(sidebar.webviewProtocol);
      }
    },
    // QuickEditShowParams are passed from CodeLens, temp fix
    // until we update to new params specific to Edit
    "continue.focusEdit": (_args?: QuickEditShowParams) => {
      focusGUI();
      void sidebar.webviewProtocol?.request("focusEdit", undefined);
    },
    "continue.exitEditMode": () => {
      editDecorationManager.clear();
      void sidebar.webviewProtocol?.request("exitEditMode", undefined);
    },
    "continue.writeCommentsForCode": () => {
      void streamInlineEdit(
        "comment",
        "このコードにコメントを書いてください。コード自体は変更しないでください。",
      );
    },
    "continue.writeDocstringForCode": () => {
      void streamInlineEdit(
        "docstring",
        "このコードにdocstringを書いてください。コード自体は変更しないでください。",
      );
    },
    "continue.fixCode": () => {
      void streamInlineEdit(
        "fix",
        "このコードを修正してください。もし既に100%正しい場合は、単にコードを書き直してください。",
      );
    },
    "continue.optimizeCode": () => {
      void streamInlineEdit("optimize", "このコードを最適化してください");
    },
    "continue.fixGrammar": () => {
      void streamInlineEdit(
        "fixGrammar",
        "この文章に文法や綴りの間違いがあれば修正してください。それ以外の大きな変更はしないでください。",
      );
    },
    "continue.clearConsole": () => {
      consoleView.clearLog();
    },
    "continue.viewLogs": () => {
      vscode.commands.executeCommand("workbench.action.toggleDevTools");
    },
    "continue.debugTerminal": async () => {
      const terminalContents = await ide.getTerminalContents();

      vscode.commands.executeCommand("schwarzemona.continueGUIView.focus");

      void sidebar.webviewProtocol?.request("userInput", {
        input: `以下のエラーが発生しました。解決方法を説明してください。\n\n${terminalContents.trim()}`,
      });
    },
    "continue.hideInlineTip": () => {
      vscode.workspace
        .getConfiguration(EXTENSION_NAME)
        .update(
          ContinueSettingKey.SHOW_INLINE_TIP,
          false,
          vscode.ConfigurationTarget.Global,
        );
    },

    // Commands without keyboard shortcuts
    "continue.addModel": () => {
      vscode.commands.executeCommand("schwarzemona.continueGUIView.focus");
      void sidebar.webviewProtocol?.request("addModel", undefined);
    },
    "continue.newSession": () => {
      void sidebar.webviewProtocol?.request("newSession", undefined);
    },

    "continue.shareSession": async (sessionId: string | undefined) => {
      if (!sessionId) {
        sessionId = await sidebar.webviewProtocol?.request(
          "getCurrentSessionId",
          undefined,
        );
      }
      if (!sessionId) {
        void vscode.window.showErrorMessage(
          "セッションIDが見つかりません。先に新しいセッションを開始してください。",
        );
        return;
      }
      //let user select the destination folder
      const destinationFolder = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: "保存先フォルダを選択",
      });
      if (!destinationFolder || destinationFolder.length === 0) {
        return;
      }

      try {
        // despite core.invoke not being async, we still need to await it, because the 'history/share' command is async
        // if not awaited, then errors will not be caught.
        // ToCoreProtocol["history/share"][1] は void と宣言されているため、await の対象が
        // void 式に見える。実際には messenger.invoke が Promise を返すので await は必須であり、
        // 型側を直すのは protocol の戻り値型を整理する別の作業を要する。
        // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression, @typescript-eslint/await-thenable
        await core.invoke("history/share", {
          id: sessionId,
          outputDir: destinationFolder[0].fsPath,
        });
      } catch (error) {
        const errorMessage = `Failed to save session: ${error instanceof Error ? error.message : String(error)}`;
        void vscode.window.showErrorMessage(errorMessage);
      }
    },
    "continue.viewHistory": () => {
      void sidebar.webviewProtocol.request("toggleHistorySidebar", undefined);
    },
    "continue.focusContinueSessionId": async (
      sessionId: string | undefined,
    ) => {
      if (!sessionId) {
        sessionId = await vscode.window.showInputBox({
          prompt: "セッションIDを入力してください",
        });
      }
      void sidebar.webviewProtocol?.request("focusContinueSessionId", {
        sessionId,
      });
    },
    "continue.applyCodeFromChat": () => {
      void sidebar.webviewProtocol.request("applyCodeFromChat", undefined);
    },
    "continue.openConfigPage": () => {
      openOrToggleConfigPage(sidebar);
    },
    "continue.selectFilesAsContext": async (
      firstUri: vscode.Uri,
      uris: vscode.Uri[],
    ) => {
      if (uris === undefined) {
        throw new Error("ファイルが選択されていません");
      }

      vscode.commands.executeCommand("schwarzemona.continueGUIView.focus");

      for (const uri of uris) {
        // If it's a folder, add the entire folder contents recursively by using walkDir (to ignore ignored files)
        const isDirectory = await vscode.workspace.fs
          .stat(uri)
          ?.then((stat) => stat.type === vscode.FileType.Directory);
        if (isDirectory) {
          for await (const fileUri of walkDirAsync(uri.toString(), ide, {
            source: "vscode continue.selectFilesAsContext command",
          })) {
            await addEntireFileToContext(
              vscode.Uri.parse(fileUri),
              sidebar.webviewProtocol,
              ide.ideUtils,
            );
          }
        } else {
          await addEntireFileToContext(
            uri,
            sidebar.webviewProtocol,
            ide.ideUtils,
          );
        }
      }
    },
    "continue.logAutocompleteOutcome": (
      completionId: string,
      completionProvider: CompletionProvider,
    ) => {
      completionProvider.accept(completionId);
    },
    "continue.logNextEditOutcomeAccept": (
      completionId: string,
      nextEditLoggingService: NextEditLoggingService,
    ) => {
      nextEditLoggingService.accept(completionId);
    },
    "continue.logNextEditOutcomeReject": (
      completionId: string,
      nextEditLoggingService: NextEditLoggingService,
    ) => {
      nextEditLoggingService.reject(completionId);
    },
    "continue.toggleTabAutocompleteEnabled": () => {
      const config = vscode.workspace.getConfiguration(EXTENSION_NAME);
      const enabled = config.get(ContinueSettingKey.ENABLE_TAB_AUTOCOMPLETE);
      const pauseOnBattery = config.get<boolean>(
        ContinueSettingKey.PAUSE_TAB_AUTOCOMPLETE_ON_BATTERY,
      );
      if (!pauseOnBattery || battery.isACConnected()) {
        config.update(
          ContinueSettingKey.ENABLE_TAB_AUTOCOMPLETE,
          !enabled,
          vscode.ConfigurationTarget.Global,
        );
      } else {
        if (enabled) {
          const paused = getStatusBarStatus() === StatusBarStatus.Paused;
          if (paused) {
            setupStatusBar(StatusBarStatus.Enabled);
          } else {
            config.update(
              ContinueSettingKey.ENABLE_TAB_AUTOCOMPLETE,
              false,
              vscode.ConfigurationTarget.Global,
            );
          }
        } else {
          setupStatusBar(StatusBarStatus.Paused);
          config.update(
            ContinueSettingKey.ENABLE_TAB_AUTOCOMPLETE,
            true,
            vscode.ConfigurationTarget.Global,
          );
        }
      }
    },
    "continue.forceAutocomplete": async () => {
      // 1. Explicitly hide any existing suggestion. This clears VS Code's cache for the current position.
      await vscode.commands.executeCommand("editor.action.inlineSuggest.hide");

      // 2. Now trigger a new one. VS Code has no cached suggestion, so it's forced to call our provider.
      await vscode.commands.executeCommand(
        "editor.action.inlineSuggest.trigger",
      );
    },

    "continue.openTabAutocompleteConfigMenu": async () => {
      const config = vscode.workspace.getConfiguration(EXTENSION_NAME);
      const quickPick = vscode.window.createQuickPick();

      const { config: continueConfig } = await configHandler.loadConfig();
      const autocompleteModels =
        continueConfig?.modelsByRole.autocomplete ?? [];
      const selected =
        continueConfig?.selectedModelByRole?.autocomplete?.title ?? undefined;

      // Toggle between Disabled, Paused, and Enabled
      const pauseOnBattery =
        config.get<boolean>(
          ContinueSettingKey.PAUSE_TAB_AUTOCOMPLETE_ON_BATTERY,
        ) && !battery.isACConnected();
      const currentStatus = getStatusBarStatus();

      let targetStatus: StatusBarStatus | undefined;
      if (pauseOnBattery) {
        // Cycle from Disabled -> Paused -> Enabled
        targetStatus =
          currentStatus === StatusBarStatus.Paused
            ? StatusBarStatus.Enabled
            : currentStatus === StatusBarStatus.Disabled
              ? StatusBarStatus.Paused
              : StatusBarStatus.Disabled;
      } else {
        // Toggle between Disabled and Enabled
        targetStatus =
          currentStatus === StatusBarStatus.Disabled
            ? StatusBarStatus.Enabled
            : StatusBarStatus.Disabled;
      }

      const nextEditEnabled =
        config.get<boolean>(ContinueSettingKey.ENABLE_NEXT_EDIT) ?? false;

      quickPick.items = [
        {
          label: "$(gear) Open settings",
        },
        {
          label: "$(comment) Open chat",
          description: getMetaKeyLabel() + " + L",
        },
        {
          label: "$(screen-full) Open full screen chat",
          description:
            getMetaKeyLabel() + " + K, " + getMetaKeyLabel() + " + M",
        },
        {
          label: quickPickStatusText(targetStatus),
          description:
            getMetaKeyLabel() + " + K, " + getMetaKeyLabel() + " + A",
        },
        ...getNextEditMenuItems(currentStatus, nextEditEnabled),
        {
          kind: vscode.QuickPickItemKind.Separator,
          label: "Switch model",
        },
        ...autocompleteModels.map((model) => ({
          label: getAutocompleteStatusBarTitle(selected, model),
          description: getAutocompleteStatusBarDescription(selected, model),
        })),
      ];
      quickPick.onDidAccept(() => {
        const selectedOption = quickPick.selectedItems[0].label;
        // 外側の `targetStatus`（quickPick 構築時の状態）と区別するため、acceptedStatus と呼ぶ。
        const acceptedStatus =
          getStatusBarStatusFromQuickPickItemLabel(selectedOption);

        if (acceptedStatus !== undefined) {
          setupStatusBar(acceptedStatus);
          config.update(
            ContinueSettingKey.ENABLE_TAB_AUTOCOMPLETE,
            acceptedStatus === StatusBarStatus.Enabled,
            vscode.ConfigurationTarget.Global,
          );
        } else if (isNextEditToggleLabel(selectedOption)) {
          handleNextEditToggle(selectedOption, config);
        } else if (
          autocompleteModels.some((model) => model.title === selectedOption)
        ) {
          if (core.configHandler.currentProfile?.profileDescription.id) {
            core.invoke("config/updateSelectedModel", {
              profileId:
                core.configHandler.currentProfile?.profileDescription.id,
              role: "autocomplete",
              title: selectedOption,
            });
          }
        } else if (selectedOption === "$(comment) Open chat") {
          vscode.commands.executeCommand("continue.focusContinueInput");
        } else if (selectedOption === "$(screen-full) Open full screen chat") {
          vscode.commands.executeCommand("continue.openInNewWindow");
        } else if (selectedOption === "$(gear) Open settings") {
          vscode.commands.executeCommand("continue.navigateTo", "/config");
        }

        quickPick.dispose();
      });
      quickPick.show();
    },
    "continue.navigateTo": (path: string, toggle: boolean) => {
      void sidebar.webviewProtocol?.request("navigateTo", { path, toggle });
      focusGUI();
    },
    "continue.convertConfigJsonToConfigYaml": async () => {
      const configJson = fs.readFileSync(getConfigJsonPath(), "utf-8");
      const parsed = JSON.parse(configJson);
      const configYaml = convertJsonToYamlConfig(parsed);

      const configYamlPath = getConfigYamlPath();
      fs.writeFileSync(configYamlPath, YAML.stringify(configYaml));
      setConfigFilePermissions(configYamlPath);

      // Open config.yaml
      await openEditorAndRevealRange(
        vscode.Uri.file(configYamlPath),
        undefined,
        undefined,
        false,
      );

      void vscode.window
        .showInformationMessage(
          "config.jsonを新しいconfig.yaml形式に変換しました。config.jsonに戻すには、config.yamlを削除または名前変更してください。",
          "ドキュメントを読む",
        )
        .then(async (selection) => {
          if (selection === "ドキュメントを読む") {
            await vscode.env.openExternal(
              vscode.Uri.parse("https://docs.continue.dev/yaml-migration"),
            );
          }
        });
    },
    "continue.enterEnterpriseLicenseKey": async () => {
      const licenseKey = await vscode.window.showInputBox({
        prompt: "エンタープライズライセンスキーを入力してください",
        password: true,
        ignoreFocusOut: true,
        placeHolder: "ライセンスキー",
      });

      if (!licenseKey) {
        return;
      }

      try {
        const isValid = core.invoke("mdm/setLicenseKey", {
          licenseKey,
        });

        if (isValid) {
          void vscode.window.showInformationMessage(
            "エンタープライズライセンスキーの検証と保存に成功しました。ウィンドウを再読み込みします。",
          );
          await new Promise((resolve) => setTimeout(resolve, 1000));
          await vscode.commands.executeCommand("workbench.action.reloadWindow");
        } else {
          void vscode.window.showErrorMessage(
            "ライセンスキーが無効です。ライセンスキーを確認してもう一度お試しください。",
          );
        }
      } catch (error) {
        void vscode.window.showErrorMessage(
          `エンタープライズライセンスキーの設定に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    "continue.toggleNextEditEnabled": () => {
      const config = vscode.workspace.getConfiguration(EXTENSION_NAME);
      const tabAutocompleteEnabled = config.get<boolean>(
        ContinueSettingKey.ENABLE_TAB_AUTOCOMPLETE,
      );

      if (!tabAutocompleteEnabled) {
        vscode.window.showInformationMessage(
          "次の編集候補機能を使用するには、まずタブ自動補完を有効にしてください",
        );
        return;
      }

      const nextEditEnabled =
        config.get<boolean>(ContinueSettingKey.ENABLE_NEXT_EDIT) ?? false;

      // updateNextEditState in VsCodeExtension.ts will handle the validation.
      config.update(
        ContinueSettingKey.ENABLE_NEXT_EDIT,
        !nextEditEnabled,
        vscode.ConfigurationTarget.Global,
      );
    },
    "continue.openInNewWindow": async () => {
      focusGUI();

      const sessionId = await sidebar.webviewProtocol.request(
        "getCurrentSessionId",
        undefined,
      );
      // Check if full screen is already open by checking open tabs
      const fullScreenTab = getFullScreenTab();

      if (fullScreenTab && fullScreenPanel) {
        // Full screen open, but not focused - focus it
        fullScreenPanel.reveal();
        return;
      }

      // Clear the sidebar to prevent overwriting changes made in fullscreen
      vscode.commands.executeCommand("continue.newSession");

      // Full screen not open - open it
      // Create the full screen panel
      const panel = vscode.window.createWebviewPanel(
        "schwarzemona.continueGUIView",
        "Continue",
        vscode.ViewColumn.One,
        {
          retainContextWhenHidden: true,
          enableScripts: true,
        },
      );
      fullScreenPanel = panel;

      // Add content to the panel
      panel.webview.html = sidebar.getSidebarContent(
        extensionContext,
        panel,
        undefined,
        undefined,
        true,
      );

      const sessionLoader = panel.onDidChangeViewState(() => {
        vscode.commands.executeCommand("continue.newSession");
        if (sessionId) {
          vscode.commands.executeCommand(
            "continue.focusContinueSessionId",
            sessionId,
          );
        }
        panel.reveal();
        sessionLoader.dispose();
      });

      // When panel closes, reset the webview and focus
      panel.onDidDispose(
        () => {
          sidebar.resetWebviewProtocolWebview();
          vscode.commands.executeCommand("continue.focusContinueInput");
        },
        null,
        extensionContext.subscriptions,
      );

      vscode.commands.executeCommand("workbench.action.copyEditorToNewWindow");
      vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    },
    "continue.forceNextEdit": async () => {
      // This is basically the same logic as forceAutocomplete.
      // I'm writing a new command KV pair here in case we diverge in features.

      await vscode.commands.executeCommand("editor.action.inlineSuggest.hide");

      await vscode.commands.executeCommand(
        "editor.action.inlineSuggest.trigger",
      );
    },
  };
};

// 同上の設計で引数 11 個。options object 化は呼び出し側含め別作業とする。
// eslint-disable-next-line max-params
export function registerAllCommands(
  context: vscode.ExtensionContext,
  ide: VsCodeIde,
  extensionContext: vscode.ExtensionContext,
  sidebar: ContinueGUIWebviewViewProvider,
  consoleView: ContinueConsoleWebviewViewProvider,
  configHandler: ConfigHandler,
  verticalDiffManager: VerticalDiffManager,
  battery: Battery,
  quickEdit: QuickEdit,
  core: Core,
  editDecorationManager: EditDecorationManager,
) {
  for (const [command, callback] of Object.entries(
    getCommandsMap(
      ide,
      extensionContext,
      sidebar,
      consoleView,
      configHandler,
      verticalDiffManager,
      battery,
      quickEdit,
      core,
      editDecorationManager,
    ),
  )) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, callback),
    );
  }
}
