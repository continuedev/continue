import { WebView } from "vscode-extension-tester";

import { SelectorUtils } from "./SelectorUtils";

export class EditSelectors {
  /** Only rendered while the GUI is in edit mode. */
  public static getEditToolbar(view: WebView) {
    return SelectorUtils.getElementByDataTestId(view, "edit-toolbar");
  }

  public static getEditAcceptButton(view: WebView) {
    return SelectorUtils.getElementByDataTestId(view, "edit-accept-button");
  }

  public static getEditRejectButton(view: WebView) {
    return SelectorUtils.getElementByDataTestId(view, "edit-reject-button");
  }
}
