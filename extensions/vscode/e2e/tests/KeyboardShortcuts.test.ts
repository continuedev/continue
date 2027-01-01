import { expect } from "chai";
import {
  EditorView,
  InputBox,
  Key,
  TextEditor,
  VSBrowser,
  WebDriver,
  WebElement,
  WebView,
  Workbench,
} from "vscode-extension-tester";

import { GlobalActions } from "../actions/Global.actions";
import { GUIActions } from "../actions/GUI.actions";
import { KeyboardShortcutsActions } from "../actions/KeyboardShortcuts.actions";
import { DEFAULT_TIMEOUT } from "../constants";
import { GUISelectors } from "../selectors/GUI.selectors";
import { TestUtils } from "../TestUtils";

describe("Keyboard Shortcuts", () => {
  let driver: WebDriver;
  let editor: TextEditor;
  let view: WebView;

  before(async function () {
    this.timeout(DEFAULT_TIMEOUT.XL);
    await GUIActions.moveContinueToSidebar(VSBrowser.instance.driver);
    await GlobalActions.disableNextEdit();
  });

  beforeEach(async function () {
    this.timeout(DEFAULT_TIMEOUT.XL);

    await TestUtils.waitForSuccess(async () => {
      await new Workbench().executeCommand("Create: New File...");
      await (
        await InputBox.create(DEFAULT_TIMEOUT.MD)
      ).selectQuickPick("Text File");
    });

    driver = VSBrowser.instance.driver;

    editor = (await new EditorView().openEditor("Untitled-1")) as TextEditor;
  });

  afterEach(async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 1000);
    await cleanupChat();
    await view.switchBack();
    await editor.clearText();
    await new EditorView().closeAllEditors();
  });

  async function cleanupChat(chatInput?: WebElement) {
    try {
      if (!chatInput) {
        chatInput = await TestUtils.waitForSuccess(async () => {
          return GUISelectors.getMessageInputFieldAtIndex(view, 0);
        });
      }
      if (
        chatInput &&
        (await chatInput.isDisplayed()) &&
        (await chatInput.isEnabled())
      ) {
        await chatInput.clear();
      }
    } catch (e) {
      console.error(`Failed to clear chat: ${e}`);
    }
  }

  /**
   * The Cmd+L command round-trips to the webview before it acts, so the result
   * is not immediate: poll instead of asserting after a fixed delay.
   */
  async function waitForMainInputFocused(
    timeout: number = DEFAULT_TIMEOUT.MD,
  ): Promise<WebElement> {
    return TestUtils.waitForSuccess(async () => {
      await driver.switchTo().defaultContent();
      ({ view } = await GUIActions.switchToReactIframe());
      const textInput = await GUISelectors.getMessageInputFieldAtIndex(view, 0);
      const activeElement: WebElement = await driver.switchTo().activeElement();
      const textInputHtml = await textInput.getAttribute("outerHTML");
      const activeElementHtml = await activeElement.getAttribute("outerHTML");
      if (textInputHtml !== activeElementHtml) {
        throw new Error("Main input is not focused yet");
      }
      return textInput;
    }, timeout);
  }

  /**
   * The Continuous view is hidden when its iframe is no longer displayed in the
   * workbench. Check from the outer window: from inside the iframe, elements
   * still report themselves as displayed because VS Code keeps the hidden
   * webview's page alive.
   */
  async function waitUntilContinueViewHidden(
    timeout: number = DEFAULT_TIMEOUT.MD,
  ) {
    await TestUtils.waitForSuccess(async () => {
      await driver.switchTo().defaultContent();
      const iframes = await GUISelectors.getAllIframes(driver);
      for (const iframe of iframes) {
        const src = await iframe.getAttribute("src");
        if (
          src?.includes("extensionId=b1tninja.continuous") &&
          (await iframe.isDisplayed())
        ) {
          throw new Error("Continuous view is still visible");
        }
      }
    }, timeout);
  }

  /**
   * Waits for the input to read `expected`. A timeout says what it read
   * instead, which Selenium's own text wait does not.
   */
  async function waitForInputText(
    input: WebElement,
    expected: string,
    timeout: number = DEFAULT_TIMEOUT.SM,
  ) {
    let actual: string | undefined;
    try {
      await driver.wait(async () => {
        actual = await input.getText();
        return actual === expected;
      }, timeout);
    } catch (e) {
      throw new Error(
        `Chat input read ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}: ${e}`,
      );
    }
  }

  /**
   * Presses Cmd+L and waits for its effect, pressing again if it had none.
   * Key presses sent while keyboard focus is stuck in a hidden webview never
   * reach VS Code, so a single press is not reliable.
   */
  async function pressContinueShortcutUntil<T>(
    effect: (timeout: number) => Promise<T>,
    attempts: number = 3,
  ): Promise<T> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      await driver.switchTo().defaultContent();
      await GUIActions.executeFocusContinueInputShortcut(driver);
      try {
        return await effect(DEFAULT_TIMEOUT.SM);
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError;
  }

  it("Should correctly undo and redo using keyboard shortcuts when writing a chat message", async () => {
    await GUIActions.executeFocusContinueInputShortcut(driver);
    ({ view } = await GUIActions.switchToReactIframe());
    const chatInput = await TestUtils.waitForSuccess(async () => {
      return GUISelectors.getMessageInputFieldAtIndex(view, 0);
    });

    await chatInput.sendKeys("HELLO ");
    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    await chatInput.sendKeys("WORLD ");
    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    await chatInput.sendKeys("HELLO ");
    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    await chatInput.sendKeys("CONTINUE");
    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    // Each chunk above is one undo step, and each key press takes one step.
    // It used to take two back and one forward (see keyHandlers.test.tsx).
    const undo = TestUtils.osControlKey + "z";
    const redo = Key.SHIFT + TestUtils.osControlKey + "z";

    await chatInput.sendKeys(undo);
    await waitForInputText(chatInput, "HELLO WORLD HELLO");

    await chatInput.sendKeys(undo);
    await waitForInputText(chatInput, "HELLO WORLD");

    await chatInput.sendKeys(undo);
    await waitForInputText(chatInput, "HELLO");

    await chatInput.sendKeys(undo);
    await waitForInputText(chatInput, "");

    await chatInput.sendKeys(redo);
    await waitForInputText(chatInput, "HELLO");

    await chatInput.sendKeys(redo);
    await waitForInputText(chatInput, "HELLO WORLD");

    await chatInput.sendKeys(redo);
    await waitForInputText(chatInput, "HELLO WORLD HELLO");

    await chatInput.sendKeys(redo);
    await waitForInputText(chatInput, "HELLO WORLD HELLO CONTINUE");
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Should not create a code block when Cmd+L is pressed on an empty document", async () => {
    expect((await editor.getText()).trim()).to.equal("");

    await GUIActions.executeFocusContinueInputShortcut(driver);

    ({ view } = await GUIActions.switchToReactIframe());

    await TestUtils.expectNoElement(async () => {
      return GUISelectors.getInputBoxCodeBlockAtIndex(view, 0);
    }, DEFAULT_TIMEOUT.XS);
    await GUIActions.executeFocusContinueInputShortcut(driver);
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Fresh VS Code window → sidebar closed → cmd+L with no code highlighted → opens sidebar and focuses input → cmd+L closes sidebar", async () => {
    const textInput = await pressContinueShortcutUntil(waitForMainInputFocused);
    expect(await textInput.isDisplayed()).to.equal(true);

    await pressContinueShortcutUntil(waitUntilContinueViewHidden);
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Send a message → focus code editor (not sidebar) → cmd+L → should focus sidebar and start a new session", async () => {
    await pressContinueShortcutUntil(waitForMainInputFocused);
    ({ view } = await GUIActions.switchToReactIframe());

    const { userMessage: userMessage0 } = TestUtils.generateTestMessagePair(0);

    await GUIActions.sendMessage({
      view,
      message: userMessage0,
      inputFieldIndex: 0,
    });

    await view.switchBack();

    // The editor may have been re-laid out while the Continuous view was open
    editor = (await new EditorView().openEditor("Untitled-1")) as TextEditor;
    await TestUtils.waitForSuccess(() => editor.click());
    await KeyboardShortcutsActions.HACK__typeWithSelect(editor, "hello");

    await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.XS);

    // A new session is started and its (empty) input gets the focus
    await pressContinueShortcutUntil(waitForMainInputFocused);

    await pressContinueShortcutUntil(waitUntilContinueViewHidden);

    // Make sure the view is visible again, so it can be cleared in afterEach()
    await pressContinueShortcutUntil(waitForMainInputFocused);
    ({ view } = await GUIActions.switchToReactIframe());
  }).timeout(DEFAULT_TIMEOUT.XL);

  it("Should create a code block when Cmd+L is pressed with text highlighted", async () => {
    const text = "Hello, world!";

    await editor.setText(text);
    await editor.selectText(text);

    await GUIActions.executeFocusContinueInputShortcut(driver);

    ({ view } = await GUIActions.switchToReactIframe());

    const codeBlock = await TestUtils.waitForSuccess(() =>
      GUISelectors.getInputBoxCodeBlockAtIndex(view, 0),
    );
    const codeblockContent = await codeBlock.getAttribute(
      "data-codeblockcontent",
    );

    expect(codeblockContent).to.equal(text);

    await GUIActions.executeFocusContinueInputShortcut(driver);
  }).timeout(DEFAULT_TIMEOUT.XL);

  // the below 2 skips are skipped because some behaviour from https://github.com/continuedev/continue/pull/6711 was reverted
  it.skip("Should create a code block with the whole file when Cmd+L is pressed on an empty line", async () => {
    const text = "Hello,\n\n\nworld!";

    await editor.setText(text);
    await editor.moveCursor(2, 1); //Move cursor to an empty line

    await GUIActions.executeFocusContinueInputShortcut(driver);

    ({ view } = await GUIActions.switchToReactIframe());

    const codeBlock = await TestUtils.waitForSuccess(() =>
      GUISelectors.getInputBoxCodeBlockAtIndex(view, 0),
    );
    const codeblockContent = await codeBlock.getAttribute(
      "data-codeblockcontent",
    );

    expect(codeblockContent).to.equal(text);
  });

  it.skip(
    "Should create a code block when Cmd+L is pressed on a non-empty line",
    async () => {
      const text = "Hello, world!";

      await editor.setText(text);
      await editor.moveCursor(1, 7); //Move cursor to the 1st space

      await GUIActions.executeFocusContinueInputShortcut(driver);

      ({ view } = await GUIActions.switchToReactIframe());

      const codeBlock = await TestUtils.waitForSuccess(() =>
        GUISelectors.getInputBoxCodeBlockAtIndex(view, 0),
      );
      const codeblockContent = await codeBlock.getAttribute(
        "data-codeblockcontent",
      );

      expect(codeblockContent).to.equal(text);
    },
  ).timeout(DEFAULT_TIMEOUT.XL);
});
