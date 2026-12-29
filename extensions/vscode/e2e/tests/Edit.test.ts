// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { expect } from "chai";
import {
  CodeLens,
  Key,
  TextEditor,
  VSBrowser,
  WebView,
} from "vscode-extension-tester";

import { EditActions } from "../actions/Edit.actions";
import { GlobalActions } from "../actions/Global.actions";
import { GUIActions } from "../actions/GUI.actions";
import { DEFAULT_TIMEOUT } from "../constants";
import { GUISelectors } from "../selectors/GUI.selectors";
import { TestUtils } from "../TestUtils";

describe("Edit Test", () => {
  let view: WebView;
  let editor: TextEditor;
  const originalEditorText = "Hello world!";
  const { userMessage, llmResponse } = TestUtils.generateTestMessagePair();

  before(async function () {
    this.timeout(DEFAULT_TIMEOUT.XL);
    await GUIActions.moveContinueToSidebar(VSBrowser.instance.driver);
    await GlobalActions.openTestWorkspace();
    ({ editor } = await GlobalActions.createAndOpenNewTextFile());
    await GlobalActions.disableNextEdit();
  });

  beforeEach(async function () {
    this.timeout(DEFAULT_TIMEOUT.XXXL);

    await GUIActions.toggleGui();
    await VSBrowser.instance.driver.actions().sendKeys(Key.ESCAPE).perform();
    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    await GlobalActions.clearAllNotifications();
    await TestUtils.waitForSuccess(async () => {
      await editor.setText(originalEditorText);
      const text = await editor.getText();
      expect(text).to.include(originalEditorText);
    }, DEFAULT_TIMEOUT.MD);
    await TestUtils.selectTextWithRetry(editor, originalEditorText);

    await EditActions.invokeEditShortcut(editor);

    // focusEdit の遷移完了(編集モードマーカー)を確定してから送信する。
    // 確定を飛ばすとモード切替に間に合わないことがあり、メッセージがチャット
    // として送信されエディターへ反映されない。詳細は enterEditModeWithRetry。
    const edit = await EditActions.enterEditModeWithRetry({
      editor,
      originalText: originalEditorText,
    });
    view = edit.view;

    // 寒冷起動では core 起動が遅れ GUI の設定Reduxが未読のままになる。
    // モデル未選出だと sendInput がサイレントに return し、何も送信されない
    // (最初の「運が悪いと失敗」の本体はこちらと疑わしい)。送信前に ModelSelect
    // へ TEST LLM が出現したことを確認する。
    await TestUtils.waitForSuccess(async () => {
      const modelButton = await GUISelectors.getModelDropdownButton(view);
      expect(await modelButton.getText()).to.include("TEST LLM");
    }, DEFAULT_TIMEOUT.XL);

    // sendInput のサイレント送信漏れや寒冷時の edit/sendPrompt 失敗は
    // 「エディターがずっと無変化」として現れる。入力欄への入力確定から
    // Mod+Enter 送信・エディター反映までを検証し、反映しなければ編集モードへ
    // 再進入して全体を再試行する。
    await EditActions.sendEditWithRetry({
      view,
      input: edit.input,
      userMessage,
      llmResponse,
      editor,
      originalText: originalEditorText,
    });
  });

  afterEach(async function () {
    this.timeout(DEFAULT_TIMEOUT.XL);

    // beforeEach が webview iframe 内で失敗しても subsequent フックが壊れないよう
    // 最初に workbench コンテキストへ戻す
    await VSBrowser.instance.driver.switchTo().defaultContent();
    await editor.focus();
    await editor.clearText();

    ({ view } = await GUIActions.switchToReactIframe());

    const tipTapEditor = await GUISelectors.getMessageInputFieldAtIndex(
      view,
      0,
    );
    await tipTapEditor.clear();
    await view.switchBack();
  });

  async function getCodeLensWithRetry(editor: TextEditor, text: string) {
    let codeLens: CodeLens | undefined;
    await TestUtils.waitForSuccess(async () => {
      codeLens = await editor.getCodeLens(text);
      expect(codeLens).to.not.equal(undefined);
    }, DEFAULT_TIMEOUT.MD);
    return codeLens;
  }

  it("Accepts an Edit in the GUI", async () => {
    ({ view } = await GUIActions.switchToReactIframe());

    await EditActions.acceptEditInGUI(view);

    await view.switchBack();

    await TestUtils.waitForSuccess(async () => {
      const editorText = await editor.getText();

      expect(
        !editorText.includes(originalEditorText) &&
          editorText.includes(llmResponse),
      ).to.equal(true);
    }, DEFAULT_TIMEOUT.SM);
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Rejects an Edit in the GUI", async () => {
    ({ view } = await GUIActions.switchToReactIframe());

    await EditActions.rejectEditInGUI(view);

    await view.switchBack();

    await TestUtils.waitForSuccess(async () => {
      const editorText = await editor.getText();

      expect(
        editorText.includes(originalEditorText) &&
          !editorText.includes(llmResponse),
      ).to.equal(true);
    }, DEFAULT_TIMEOUT.SM);
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Accepts an Edit using CodeLens buttons", async () => {
    const acceptCodeLens = await getCodeLensWithRetry(editor, "承認");
    await acceptCodeLens?.click();

    await TestUtils.waitForSuccess(async () => {
      const editorText = await editor.getText();

      expect(
        !editorText.includes(originalEditorText) &&
          editorText.includes(llmResponse),
      ).to.equal(true);
    }, DEFAULT_TIMEOUT.SM);
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Rejects an Edit using CodeLens buttons", async () => {
    const rejectCodeLens = await getCodeLensWithRetry(editor, "却下");
    await rejectCodeLens?.click();

    await TestUtils.waitForSuccess(async () => {
      const editorText = await editor.getText();

      expect(
        editorText.includes(originalEditorText) &&
          !editorText.includes(llmResponse),
      ).to.equal(true);
    }, DEFAULT_TIMEOUT.SM);
  }).timeout(DEFAULT_TIMEOUT.XL);
});
