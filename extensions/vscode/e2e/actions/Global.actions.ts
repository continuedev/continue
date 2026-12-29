// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as fs from "node:fs";
import * as path from "node:path";

import {
  By,
  EditorView,
  InputBox,
  TextEditor,
  VSBrowser,
  Workbench,
} from "vscode-extension-tester";

import { DEFAULT_TIMEOUT } from "../constants";
import { TestUtils } from "../TestUtils";

export class GlobalActions {
  static defaultFolder = "e2e/test-continue";
  public static defaultNewFilename = "test.py";

  public static async openTestWorkspace() {
    await VSBrowser.instance.openResources(GlobalActions.defaultFolder);
    await new Workbench().executeCommand(
      "Notifications: Clear All Notifications",
    );
  }

  public static async clearAllNotifications() {
    await new Workbench().executeCommand(
      "Notifications: Clear All Notifications",
    );
  }

  public static async createAndOpenNewTextFile(): Promise<{
    editor: TextEditor;
  }> {
    await new Workbench().executeCommand("Create: New File...");
    await (
      await InputBox.create(DEFAULT_TIMEOUT.MD)
    ).selectQuickPick("Text File");
    const editor = (await new EditorView().openEditor(
      "Untitled-1",
    )) as TextEditor;

    return { editor };
  }

  public static async createAndSaveNewFile(
    filename = GlobalActions.defaultNewFilename,
  ): Promise<{
    editor: TextEditor;
  }> {
    await GlobalActions.createAndOpenNewTextFile();

    await new Workbench().executeCommand("File: Save As...");
    const inputBox = await InputBox.create(DEFAULT_TIMEOUT.MD);

    // Get current path and replace filename
    const currentPath = await inputBox.getText();
    const pathParts = currentPath.split(/[\\/]/);
    pathParts[pathParts.length - 1] = filename;
    const newPath = pathParts.join("/");

    await inputBox.setText(newPath);

    await inputBox.confirm();
    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    const editor = (await new EditorView().openEditor(filename)) as TextEditor;

    return { editor };
  }

  public static async deleteFileFromFolder(
    filename = GlobalActions.defaultNewFilename,
    folder = GlobalActions.defaultFolder,
  ): Promise<void> {
    const folderPath = path.join(process.cwd(), folder);
    const filePath = path.join(folderPath, filename);

    try {
      await fs.promises.unlink(filePath);
    } catch (error) {
      console.warn(`Failed to delete file ${filePath}:`, error);
    }
  }

  /**
   * ExTester の StatusBar.getItems()/テキスト検索では Continue の項目を
   * 取得できない(実体は footer.part.statusbar 内の a[aria-label])。
   * `.part.statusbar` にスコープした a[aria-label*='Continue'] から読み取る
   * ことで、同じ aria-label でマッチする Activity Bar の Continue アイコンを
   * 排除する。aria-label に "(NE)" を含む項目があれば Next Edit 有効。
   * トグルはコマンド ID を直接実行し、コマンドパレット title のローカライズ
   * 問題に影響されない。期待状態になるまで読み直し込みで最大3回トグルする。
   */
  static async setNextEditEnabled(enabled: boolean) {
    process.env.CONTINUE_E2E_NON_NEXT_EDIT_TEST = "true";

    // Initial wait and clear
    await TestUtils.waitForTimeout(1000);
    await GlobalActions.clearAllNotifications();

    // Continue の項目は起動後約3秒で出現するため、ステータスバーに最低1つの
    // Continue 項目が現れるまで待ってから "(NE)" の有無を判定する。
    const readHasNE = async (): Promise<boolean> => {
      const items = await VSBrowser.instance.driver.findElements(
        By.css(".part.statusbar a[aria-label*='Continue']"),
      );
      if (items.length === 0) {
        throw new Error("Continue status bar items not found yet");
      }
      for (const item of items) {
        const label = (await item.getAttribute("aria-label")) ?? "";
        if (label.includes("(NE)")) {
          return true;
        }
      }
      return false;
    };

    for (let attempt = 1; attempt <= 3; attempt++) {
      const hasNE = await TestUtils.waitForSuccess(
        readHasNE,
        DEFAULT_TIMEOUT.XL,
      );
      console.log("hasNE:", hasNE);
      if (hasNE === enabled) {
        return;
      }

      await new Workbench().executeCommand("continue.toggleNextEditEnabled");
      await TestUtils.waitForTimeout(500);
      await GlobalActions.clearAllNotifications();
    }

    const hasNE = await TestUtils.waitForSuccess(readHasNE, DEFAULT_TIMEOUT.MD);
    throw new Error(
      `Next Edit を enabled=${enabled} に切り替えられませんでした (status bar hasNE=${hasNE})`,
    );
  }

  static async disableNextEdit() {
    await this.setNextEditEnabled(false);
  }
}
