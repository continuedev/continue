import { expect } from "chai";
import { TextEditor, VSBrowser, Workbench } from "vscode-extension-tester";

import { DEFAULT_TIMEOUT } from "../constants";
import { NextEditSelectors } from "../selectors/NextEdit.selectors";
import { TestUtils } from "../TestUtils";

export class NextEditActions {
  /**
   * Test accepting a Next Edit suggestion with Tab.
   */
  public static async acceptNextEditSuggestion(editor: TextEditor) {
    const hasDecoration = await NextEditActions.forceNextEdit(editor);
    expect(hasDecoration).to.be.true;

    await new Workbench().executeCommand(
      "Continuous: Accept Next Edit Suggestion",
    );

    // Wait until HELLO is written into the editor. This must throw while it is
    // missing: waitForSuccess counts any return value, false too, as success.
    await TestUtils.waitForSuccess(async () => {
      expect(await editor.getTextAtLine(2)).to.equal("HELLO");
    });
    return true;
  }

  /**
   * Test rejecting a Next Edit suggestion with Esc.
   */
  public static async rejectNextEditSuggestion(editor: TextEditor) {
    const hasDecoration = await NextEditActions.forceNextEdit(editor);
    expect(hasDecoration).to.be.true;

    await new Workbench().executeCommand(
      "Continuous: Hide Next Edit Suggestion",
    );

    // Check if the editor text didn't change.
    expect(await editor.getText()).to.equal("def main():\n   s");
    return true;
  }

  /**
   * Force a Next Edit suggestion using command.
   */
  public static async forceNextEdit(editor: TextEditor): Promise<boolean> {
    console.log("Starting forceNextEdit...");
    await editor.setText("def main():\n   s");
    console.log("Text set in editor");
    await editor.moveCursor(2, 4);
    console.log("Cursor moved to position 2, 4");

    await new Workbench().executeCommand("Continuous: Force Next Edit");
    console.log("Executed 'Force Next Edit' command");

    // console.log("Waiting for SVG decoration to appear...");
    // await TestUtils.waitForTimeout(DEFAULT_TIMEOUT.MD);
    // console.log("Wait completed, looking for decoration...");
    console.log("Looking for decoration...");

    const svgDecoration = await TestUtils.waitForSuccess(
      () => NextEditSelectors.getSvgDecoration(VSBrowser.instance.driver),
      DEFAULT_TIMEOUT.XL,
    );

    const result = svgDecoration !== null;
    console.log("SVG decoration search result:", result);
    return result;
  }

  public static async reload(): Promise<void> {
    await new Workbench().executeCommand("workbench.action.reloadWindow");
  }
}
