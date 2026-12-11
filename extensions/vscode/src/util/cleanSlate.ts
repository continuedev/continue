import fs from "fs";

import { getAivenueGlobalPath } from "core/util/paths";
import { ExtensionContext } from "vscode";

/**
 * Clear all Aivenue-related artifacts to simulate a brand new user
 */
export function cleanSlate(context: ExtensionContext) {
  // Commented just to be safe
  // // Remove ~/.aivenue
  // const aivenuePath = getAivenueGlobalPath();
  // if (fs.existsSync(aivenuePath)) {
  //   fs.rmSync(aivenuePath, { recursive: true, force: true });
  // }
  // // Clear extension's globalState
  // context.globalState.keys().forEach((key) => {
  //   context.globalState.update(key, undefined);
  // });
}
