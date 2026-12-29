// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { expect } from "chai";
import {
  Key,
  TextEditor,
  VSBrowser,
  WebElement,
  WebView,
  Workbench,
} from "vscode-extension-tester";

import { EditSelectors } from "../selectors/Edit.selectors";
import { GUISelectors } from "../selectors/GUI.selectors";
import { TestUtils } from "../TestUtils";
import { GUIActions } from "./GUI.actions";

export class EditActions {
  static async invokeEditShortcut(editor: TextEditor) {
    await editor.focus();
    await new Workbench().executeCommand("continue.focusEdit");
  }

  /**
   * focusEdit は webview 側で非同期に編集モードへ遷移するため、遷移完了の確
   * 認なしに送信するとメッセージがチャットへ流れ込む。さらに最初の focusEdit
   * は選択喪失や codeToEdit の往復失敗で取り消される経路があるため、マーカー
   * 不在時は再選択+再実行で復旧する。確定済みの編集モード入力要素を返す。
   */
  static async enterEditModeWithRetry({
    editor,
    originalText,
    attempts = 3,
    pollTimeout = 8_000,
  }: {
    editor: TextEditor;
    originalText: string;
    attempts?: number;
    pollTimeout?: number;
  }): Promise<{ view: WebView; input: WebElement }> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const { view } = await GUIActions.switchToReactIframe();
        const input = await TestUtils.waitForSuccess(
          async () => {
            let element: WebElement;
            try {
              element = await GUISelectors.getEditModeInputField(view);
            } catch {
              // data-in-edit を含まないバンドルの場合、EditToolbar で
              // 編集モードを検知するフォールバックを使う
              await GUISelectors.getEditToolbarBackLink(view);
              console.log("Edit mode detected via EditToolbar fallback");
              element = await GUISelectors.getMessageInputFieldAtIndex(view, 0);
            }
            if (!(await element.isDisplayed())) {
              throw new Error("Edit mode input is not displayed");
            }
            return element;
          },
          pollTimeout,
          250,
        );
        return { view, input };
      } catch (error) {
        console.log(
          `Edit mode not active (attempt ${attempt}/${attempts}):`,
          error,
        );
        if (attempt < attempts) {
          // VS Code 側操作は workbench コンテキストで行う必要がある
          await VSBrowser.instance.driver.switchTo().defaultContent();
          await TestUtils.selectTextWithRetry(editor, originalText, 5_000);
          await EditActions.invokeEditShortcut(editor);
        }
      }
    }

    await EditActions.logEditModeDiagnostics();
    throw new Error(
      `Edit mode did not activate after ${attempts} focusEdit attempts`,
    );
  }

  /**
   * 送信失敗や編集モード喪失後に、workbench コンテキストで再選択→focusEdit を
   * 行い、webview 内で確定した編集モード入力要素を返す。
   */
  static async reEnterEditMode(
    editor: TextEditor,
    originalText: string,
  ): Promise<{ view: WebView; input: WebElement }> {
    await VSBrowser.instance.driver.switchTo().defaultContent();
    await TestUtils.selectTextWithRetry(editor, originalText, 5_000);
    await EditActions.invokeEditShortcut(editor);

    const { view } = await GUIActions.switchToReactIframe();
    const input = await TestUtils.waitForSuccess(
      async () => {
        const element = await GUISelectors.getEditModeInputField(view);
        if (!(await element.isDisplayed())) {
          throw new Error("Edit mode input is not displayed");
        }
        return element;
      },
      8_000,
      250,
    );
    return { view, input };
  }

  /**
   * sendInput はモデル未選出や codeToEdit 未準備でサイレントに return する、
   * Enter が enterToSend 設定の伝播に間に合わない、送信キーがワークベンチに
   * 吸われる、寒冷時の edit/sendPrompt が失敗する、といった経路で「送信された
   * のにエディターへ編集が反映されない」ことがある。メッセージが入力欄へ入っ
   * たことを確認し、設定に依存せず送信できる Mod+Enter で送信し、エディター
   * への反映を待つ。反映されなければ編集モードへ再進入して全体を再試行する。
   */
  static async sendEditWithRetry({
    view,
    input,
    userMessage,
    llmResponse,
    editor,
    originalText,
    attempts = 3,
    streamTimeout = 30_000,
  }: {
    view: WebView;
    input: WebElement;
    userMessage: string;
    llmResponse: string;
    editor: TextEditor;
    originalText: string;
    attempts?: number;
    streamTimeout?: number;
  }): Promise<void> {
    let activeView = view;
    let activeInput = input;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        if (!(await activeInput.isDisplayed())) {
          throw new Error("Edit mode input is not displayed");
        }
        await activeInput.click();
        await activeInput.sendKeys(userMessage);
        await TestUtils.waitForSuccess(
          async () => {
            const typed = await activeInput.getText();
            if (!typed.includes(userMessage)) {
              throw new Error(
                `Edit input did not receive the message (got "${typed}")`,
              );
            }
          },
          5_000,
          200,
        );
        // Mod+Enter は enterToSend 設定にかかわらず送信する(単独 Enter は
        // 設定 ref の更新完了まで改行扱いになる競合がある)
        await activeInput.sendKeys(
          Key.chord(TestUtils.osControlKey, Key.ENTER),
        );
      } catch (error) {
        console.log(
          `Edit send failed (attempt ${attempt}/${attempts}):`,
          error,
        );
        if (attempt === attempts) {
          throw error;
        }
        ({ view: activeView, input: activeInput } =
          await EditActions.reEnterEditMode(editor, originalText));
        continue;
      }

      // エディターは workbench フレーム側にあるため戻ってから読む
      await activeView.switchBack();
      try {
        await TestUtils.waitForSuccess(
          async () => {
            const editorText = await editor.getText();
            expect(editorText).to.include(llmResponse);
          },
          streamTimeout,
          500,
        );
        return;
      } catch (error) {
        console.log(
          `Edit stream not applied to the editor (attempt ${attempt}/${attempts}):`,
          error,
        );
        if (attempt === attempts) {
          await EditActions.logEditModeDiagnostics();
          throw error;
        }
        ({ view: activeView, input: activeInput } =
          await EditActions.reEnterEditMode(editor, originalText));
      }
    }
  }

  /**
   * 失敗時に DOM の事実を logs へ残す。data-in-edit が 0 件なら GUI バンドル
   * 旧版、>0 だが active 0 件なら編集モード遷移自体の失敗を意味する。
   */
  static async logEditModeDiagnostics(): Promise<void> {
    const driver = VSBrowser.instance.driver;
    try {
      await GUIActions.switchToReactIframe();
      const info = await driver.executeScript(`
        return JSON.stringify({
          inEditMarkers: document.querySelectorAll("[data-in-edit]").length,
          activeEditMarkers: document.querySelectorAll("[data-in-edit='true']")
            .length,
          tiptapInputs: document.querySelectorAll(".tiptap").length,
        });
      `);
      console.log("Edit mode DOM diagnostics:", info);
    } catch (error) {
      console.log("Edit mode DOM diagnostics unavailable:", error);
    }
  }

  static async acceptEditInGUI(view: WebView): Promise<void> {
    await TestUtils.waitForSuccess(async () =>
      (await EditSelectors.getEditAcceptButton(view)).click(),
    );
    await view.switchBack();
  }

  static async rejectEditInGUI(view: WebView): Promise<void> {
    await TestUtils.waitForSuccess(async () =>
      (await EditSelectors.getEditRejectButton(view)).click(),
    );
    await view.switchBack();
  }

  static async acceptEditWithCodeLens(editor: TextEditor): Promise<void> {
    const acceptCodeLens = await editor.getCodeLens("承認");
    await acceptCodeLens?.click();
  }

  static async rejectEditWithCodeLens(editor: TextEditor): Promise<void> {
    const rejectCodeLens = await editor.getCodeLens("却下");
    await rejectCodeLens?.click();
  }
}
