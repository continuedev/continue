import { act } from "@testing-library/react";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";

/**
 * What VS Code does when the panel is shown or hidden: the extension host says
 * so, and `document.visibilityState` stays "visible". Call
 * `resetPanelVisibility` after the test.
 */
export const hostSaysPanelVisible = (visible: boolean) =>
  act(async () => {
    new MockIdeMessenger().mockMessageToWebview("panelVisibility", { visible });
  });
